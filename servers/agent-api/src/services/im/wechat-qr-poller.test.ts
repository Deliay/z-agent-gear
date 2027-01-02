import { describe, it, expect, vi, beforeEach } from 'vitest';
import { config } from '../../config/index.js';
import { readContext, runWithLogContext } from '../../observability/log-context.js';
import {
  getRequestAuth,
  getWorkspaceContext,
  runWithRequestAuth,
  runWithWorkspace,
  type RequestAuthContext,
  type WorkspaceContext,
} from '../workspace-context.js';
import { decrypt } from '../crypto.js';
import {
  WECHAT_QR_BACKOFF_MS,
  WECHAT_QR_CONFIRM_LOCK_TTL_SECONDS,
  WECHAT_QR_LOCK_RETRY_DELAY_MS,
  WECHAT_QR_NORMAL_PENDING_DELAY_MS,
  WECHAT_QR_POLL_LEASE_TTL_MS,
  WECHAT_QR_POLL_TIMEOUT_MS,
  WECHAT_QR_SCANNED_DELAY_MS,
  WECHAT_QR_TERMINAL_TTL_SECONDS,
  WechatQrPoller,
  wechatQrKey,
  wechatQrLeaseKey,
  wechatQrLockKey,
  type PollerLogger,
  type StoredQrSession,
  type WechatQrPollerDeps,
} from './wechat-qr-poller.js';

const mocks = vi.hoisted(() => ({
  connection: null as Record<string, unknown> | null,
  connectionError: null as Error | null,
  upsert: vi.fn(),
}));

vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: {
    findOne: () => ({
      lean: async () => {
        if (mocks.connectionError) throw mocks.connectionError;
        return mocks.connection;
      },
    }),
  },
}));
vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: {
    upsertActiveBinding: (...args: unknown[]) => mocks.upsert(...args),
  },
}));

const QR_ID = 'qr-poll-1';
const CONNECTION_ID = '507f1f77bcf86cd799439011';
const USER = '507f1f77bcf86cd799439012';
const TENANT = '507f1f77bcf86cd799439013';
const NOW = Date.parse('2027-01-02T00:00:00.000Z');

function createFakeRedis() {
  const map = new Map<string, string>();
  const ttlMs = new Map<string, number | null>();
  const sets: Array<{ key: string; value: string; ttlMs: number | null; nx: boolean }> = [];
  return {
    map,
    ttlMs,
    sets,
    async set(key: string, value: string, ...args: unknown[]) {
      let ttl: number | null = null;
      let nx = false;
      for (let i = 0; i < args.length; i += 1) {
        const arg = String(args[i]).toUpperCase();
        if (arg === 'EX') {
          ttl = Number(args[i + 1]) * 1_000;
          i += 1;
        } else if (arg === 'PX') {
          ttl = Number(args[i + 1]);
          i += 1;
        } else if (arg === 'NX') {
          nx = true;
        }
      }
      if (nx && map.has(key)) return null;
      map.set(key, value);
      ttlMs.set(key, ttl);
      sets.push({ key, value, ttlMs: ttl, nx });
      return 'OK';
    },
    async get(key: string) {
      return map.get(key) ?? null;
    },
    async del(key: string) {
      map.delete(key);
      ttlMs.delete(key);
      return 1;
    },
    async eval(script: string, _numKeys: number, ...args: unknown[]) {
      const key = String(args[0]);
      if (script.includes('pexpire')) {
        if (map.get(key) === args[1]) {
          ttlMs.set(key, Number(args[2]));
          return 1;
        }
        return 0;
      }
      if (script.includes('cjson.decode')) {
        const current = map.get(key);
        if (!current) return 0;
        try {
          const parsed = JSON.parse(current) as { status?: string };
          if (parsed.status === 'CONFIRMED' || parsed.status === 'EXPIRED' || parsed.status === 'FAILED') {
            return 0;
          }
        } catch {
          return 0;
        }
        map.set(key, String(args[1]));
        ttlMs.set(key, Number(args[2]) * 1_000);
        return 1;
      }
      if (map.get(key) === args[1]) {
        map.delete(key);
        ttlMs.delete(key);
        return 1;
      }
      return 0;
    },
  };
}

function baseSession(overrides: Partial<StoredQrSession> = {}): StoredQrSession {
  return {
    userId: USER,
    tenantId: TENANT,
    appConnectionId: CONNECTION_ID,
    status: 'PENDING',
    qrContent: 'https://liteapp.weixin.qq.com/q/poll-test',
    qrImageDataUrl: 'data:image/png;base64,AA',
    pollToken: 'poll-token-secret',
    expiresAt: new Date(NOW + 300_000).toISOString(),
    errorCode: null,
    ...overrides,
  };
}

function enabledConnection() {
  return {
    _id: CONNECTION_ID,
    platform: 'WECHAT',
    mode: 'ILINK_POLLING',
    enabled: true,
    tenantId: TENANT,
    deletedAt: null,
  };
}

async function waitUntil(cond: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timeout');
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
}

function createFakeLogger() {
  const calls: Array<{ level: string; args: unknown[] }> = [];
  const logger: PollerLogger = {
    debug: (...args: unknown[]) => void calls.push({ level: 'debug', args }),
    info: (...args: unknown[]) => void calls.push({ level: 'info', args }),
    warn: (...args: unknown[]) => void calls.push({ level: 'warn', args }),
    error: (...args: unknown[]) => void calls.push({ level: 'error', args }),
  };
  return { logger, calls };
}

function readSession(redis: ReturnType<typeof createFakeRedis>, qrId = QR_ID): StoredQrSession {
  return JSON.parse(redis.map.get(wechatQrKey(qrId))!) as StoredQrSession;
}

interface HarnessOptions {
  qrId?: string;
  initialSession?: StoredQrSession;
  poll?: (...args: any[]) => any;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  connection?: Record<string, unknown> | null | (() => Record<string, unknown> | null);
  now?: () => number;
  deps?: Partial<WechatQrPollerDeps>;
}

function createHarness(options: HarnessOptions = {}) {
  const qrId = options.qrId ?? QR_ID;
  const redis = createFakeRedis();
  const initial = options.initialSession ?? baseSession();
  redis.map.set(wechatQrKey(qrId), JSON.stringify(initial));
  const pollQrAuth =
    options.poll ??
    vi.fn(async () => ({ status: 'EXPIRED' as const }));
  mocks.connection = enabledConnection();
  mocks.connectionError = null;
  mocks.upsert = vi.fn(async (input: Record<string, unknown>) => ({
    id: 'binding-1',
    ...input,
  }));
  const startRuntime = vi.fn(async (_bindingId: string) => undefined);
  const { logger, calls: logCalls } = createFakeLogger();
  const sleep =
    options.sleep ??
    (async () => {
      await Promise.resolve();
    });
  const poller = new WechatQrPoller({
    redisFactory: () => redis as never,
    now: options.now ?? (() => NOW),
    sleep,
    platformClient: () => ({ pollQrAuth: pollQrAuth as never }),
    startRuntime,
    logger,
    ...options.deps,
  });
  if (options.connection !== undefined) {
    mocks.connection =
      typeof options.connection === 'function' ? options.connection() : options.connection;
  }
  return { qrId, redis, poller, pollQrAuth, startRuntime, logger, logCalls, sleep };
}

async function waitDone(poller: WechatQrPoller): Promise<void> {
  await waitUntil(() => poller.activeQrIds().length === 0, 3_000);
}

describe('WechatQrPoller', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connection = enabledConnection();
    mocks.connectionError = null;
  });

  it('常量：退避序列/延迟/锁 TTL/租约 TTL 公式（默认 60s）', () => {
    expect(WECHAT_QR_BACKOFF_MS).toEqual([500, 1_000, 2_000, 3_000]);
    expect(WECHAT_QR_NORMAL_PENDING_DELAY_MS).toBe(1_000);
    expect(WECHAT_QR_SCANNED_DELAY_MS).toBe(500);
    expect(WECHAT_QR_LOCK_RETRY_DELAY_MS).toBe(300);
    expect(WECHAT_QR_CONFIRM_LOCK_TTL_SECONDS).toBe(30);
    expect(WECHAT_QR_TERMINAL_TTL_SECONDS).toBe(60);
    const pollTimeout = Math.max(config.imHttpTimeoutMs, 40_000);
    expect(WECHAT_QR_POLL_TIMEOUT_MS).toBe(pollTimeout);
    expect(WECHAT_QR_POLL_LEASE_TTL_MS).toBe(Math.max(60_000, pollTimeout + 20_000));
    if (pollTimeout === 40_000) expect(WECHAT_QR_POLL_LEASE_TTL_MS).toBe(60_000);
  });

  it('ensureStarted 获取租约（SET NX PX，TTL 覆盖长轮询）并单飞；并发调用仅一个循环', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => ({ status: 'PENDING', transient: false })),
      sleep: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      },
    });
    await Promise.all([
      harness.poller.ensureStarted(harness.qrId),
      harness.poller.ensureStarted(harness.qrId),
      harness.poller.ensureStarted(harness.qrId),
    ]);
    const leaseKey = wechatQrLeaseKey(harness.qrId);
    expect(harness.redis.map.get(leaseKey)).toBeTruthy();
    expect(harness.redis.ttlMs.get(leaseKey)).toBe(WECHAT_QR_POLL_LEASE_TTL_MS);
    const leaseSets = harness.redis.sets.filter((s) => s.key === leaseKey && s.nx);
    expect(leaseSets.length).toBe(1);
    await waitUntil(() => (harness.pollQrAuth as ReturnType<typeof vi.fn>).mock.calls.length > 0);
    await harness.poller.stopAllPollers();
    await waitDone(harness.poller);
    expect(harness.redis.map.has(leaseKey)).toBe(false);
  });

  it('pollTimeoutMs 配置变化时租约 TTL 按 max(60s, pollTimeoutMs+20s) 计算', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => ({ status: 'PENDING', transient: false })),
      deps: { pollTimeoutMs: 50_000 },
      sleep: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      },
    });
    await harness.poller.ensureStarted(harness.qrId);
    const leaseKey = wechatQrLeaseKey(harness.qrId);
    expect(harness.redis.ttlMs.get(leaseKey)).toBe(70_000);
    await harness.poller.stopAllPollers();
    await waitDone(harness.poller);
  });

  it('PENDING 不降级不终态；正常 PENDING 固定 1000ms 并重置退避；瞬态错误 500→1000→2000→3000 有界退避', async () => {
    const sequence = [
      { status: 'PENDING', transient: true },
      { status: 'PENDING', transient: true },
      { status: 'PENDING', transient: true },
      { status: 'PENDING', transient: true },
      { status: 'PENDING', transient: true },
      { status: 'PENDING', transient: false },
      { status: 'PENDING', transient: true },
      { status: 'SCANNED' },
      { status: 'PENDING', transient: false },
      { status: 'EXPIRED' },
    ];
    let index = 0;
    const poll = vi.fn(async () => sequence[Math.min(index++, sequence.length - 1)]);
    const sleeps: number[] = [];
    const snapshots: Array<{ status: string; errorCode: string | null; hasQr: boolean; hasToken: boolean }> = [];
    const harness = createHarness({
      poll,
      sleep: async (ms) => {
        sleeps.push(ms);
        const current = readSession(harness.redis);
        snapshots.push({
          status: current.status,
          errorCode: current.errorCode,
          hasQr: Boolean(current.qrContent && current.qrImageDataUrl),
          hasToken: Boolean(current.pollToken),
        });
      },
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);

    expect(sleeps).toEqual([500, 1_000, 2_000, 3_000, 3_000, 1_000, 500, 500, 500]);
    for (const snap of snapshots.slice(0, 7)) {
      expect(snap.status).toBe('PENDING');
      expect(snap.errorCode).toBeNull();
      expect(snap.hasQr).toBe(true);
      expect(snap.hasToken).toBe(true);
    }
    expect(snapshots[7]).toMatchObject({ status: 'SCANNED', errorCode: null, hasQr: true, hasToken: true });
    expect(snapshots[8]).toMatchObject({ status: 'SCANNED', errorCode: null, hasQr: true, hasToken: true });
    const final = readSession(harness.redis);
    expect(final).toMatchObject({
      status: 'EXPIRED',
      errorCode: 'IM_QR_AUTH_EXPIRED',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(harness.redis.ttlMs.get(wechatQrKey(harness.qrId))).toBe(60_000);
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(harness.startRuntime).not.toHaveBeenCalled();
  });

  it('SCANNED 保留展示字段，非终态写回按剩余 TTL（不重置 300s）', async () => {
    const initial = baseSession({ expiresAt: new Date(NOW + 120_000).toISOString() });
    const sequence = [{ status: 'SCANNED' }, { status: 'EXPIRED' }];
    let index = 0;
    let scannedSnapshot: StoredQrSession | null = null;
    let scannedTtl: number | null | undefined;
    const harness = createHarness({
      initialSession: initial,
      poll: vi.fn(async () => sequence[Math.min(index++, sequence.length - 1)]),
      sleep: async () => {
        if (!scannedSnapshot) {
          scannedSnapshot = readSession(harness.redis);
          scannedTtl = harness.redis.ttlMs.get(wechatQrKey(harness.qrId));
        }
      },
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);

    expect(scannedSnapshot).toMatchObject({
      status: 'SCANNED',
      qrContent: initial.qrContent,
      qrImageDataUrl: initial.qrImageDataUrl,
      pollToken: initial.pollToken,
      errorCode: null,
    });
    expect(scannedTtl).toBe(120_000);
    const final = readSession(harness.redis);
    expect(final.status).toBe('EXPIRED');
    expect(final.qrContent).toBeNull();
    expect(final.qrImageDataUrl).toBeNull();
    expect(final.pollToken).toBeNull();
  });

  it('并发 ensureStarted 单飞确认只 upsert 一次并只启动一次 runtime', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => ({
        status: 'CONFIRMED',
        botToken: 'wx-bot-concurrent',
        ilinkBotId: 'ilink-concurrent',
        externalUserId: 'wx-concurrent',
      })),
    });
    await Promise.all([
      harness.poller.ensureStarted(harness.qrId),
      harness.poller.ensureStarted(harness.qrId),
      harness.poller.ensureStarted(harness.qrId),
    ]);
    await waitDone(harness.poller);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(harness.startRuntime).toHaveBeenCalledTimes(1);
    expect(harness.startRuntime).toHaveBeenCalledWith('binding-1');
    expect(readSession(harness.redis).status).toBe('CONFIRMED');
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);
  });

  it('平台显式 FAILED 写入白名单 errorCode 并清空展示字段/释放租约', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => ({ status: 'FAILED', errorCode: 'IM_PLATFORM_REJECTED' })),
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    const final = readSession(harness.redis);
    expect(final).toMatchObject({
      status: 'FAILED',
      errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(harness.redis.ttlMs.get(wechatQrKey(harness.qrId))).toBe(60_000);
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);
    const harness2 = createHarness({
      qrId: 'qr-failed-2',
      poll: vi.fn(async () => ({ status: 'FAILED', errorCode: 'Im connection not enabled' })),
    });
    await harness2.poller.ensureStarted(harness2.qrId);
    await waitDone(harness2.poller);
    expect(readSession(harness2.redis, harness2.qrId).errorCode).toBe('Im connection not enabled');
  });

  it('等待期接入停用/删除直接收敛 FAILED + Im connection not enabled，不请求上游', async () => {
    const harness = createHarness({
      connection: { ...enabledConnection(), enabled: false },
      poll: vi.fn(async () => ({ status: 'PENDING', transient: false })),
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    expect(harness.pollQrAuth).not.toHaveBeenCalled();
    const final = readSession(harness.redis);
    expect(final).toMatchObject({
      status: 'FAILED',
      errorCode: 'Im connection not enabled',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(harness.redis.ttlMs.get(wechatQrKey(harness.qrId))).toBe(60_000);
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);

    const deleted = createHarness({
      qrId: 'qr-deleted-connection',
      connection: null,
      poll: vi.fn(async () => ({ status: 'PENDING', transient: false })),
    });
    await deleted.poller.ensureStarted(deleted.qrId);
    await waitDone(deleted.poller);
    expect(deleted.pollQrAuth).not.toHaveBeenCalled();
    expect(readSession(deleted.redis, deleted.qrId)).toMatchObject({
      status: 'FAILED',
      errorCode: 'Im connection not enabled',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
  });

  it('到期会话在轮询中收敛 EXPIRED + IM_QR_AUTH_EXPIRED', async () => {
    let now = NOW;
    const initial = baseSession({ expiresAt: new Date(NOW + 1_000).toISOString() });
    const harness = createHarness({
      initialSession: initial,
      now: () => now,
      poll: vi.fn(async () => {
        now = NOW + 2_000;
        return { status: 'PENDING', transient: false };
      }),
      sleep: async () => undefined,
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    const final = readSession(harness.redis);
    expect(final.status).toBe('EXPIRED');
    expect(final.errorCode).toBe('IM_QR_AUTH_EXPIRED');
    expect(harness.pollQrAuth).toHaveBeenCalledTimes(1);
  });

  it('CONFIRMED 必需字段缺失 → FAILED + IM_CONNECTIVITY_TEST_FAILED，不写绑定', async () => {
    for (const [qrId, polled] of [
      [QR_ID, { status: 'CONFIRMED', externalUserId: 'wx-u', botToken: '' }],
      ['qr-missing-user', { status: 'CONFIRMED', botToken: 'bt', externalUserId: '   ' }],
    ] as const) {
      const harness = createHarness({
        qrId,
        poll: vi.fn(async () => polled),
      });
      await harness.poller.ensureStarted(qrId);
      await waitDone(harness.poller);
      const final = readSession(harness.redis, qrId);
      expect(final).toMatchObject({
        status: 'FAILED',
        errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
        qrContent: null,
        qrImageDataUrl: null,
        pollToken: null,
      });
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(harness.startRuntime).not.toHaveBeenCalled();
    }
  });

  it('确认锁被占时短延迟重试，成功后仅 upsert/启动 runtime 一次；base_url 整体加密写入', async () => {
    const lockKey = wechatQrLockKey(QR_ID);
    const sleeps: number[] = [];
    const harness = createHarness({
      deps: { lockRetryDelayMs: 10 },
      poll: vi.fn(async () => ({
        status: 'CONFIRMED',
        botToken: 'wx-bot-secret',
        ilinkBotId: 'ilink-bot-1',
        externalUserId: 'wx-user-1',
        displayName: 'WeChat One',
        baseUrl: 'https://ilink.example.com/base',
      })),
      sleep: async (ms) => {
        sleeps.push(ms);
        if (harness.redis.map.has(lockKey)) {
          // 模拟确认锁 TTL 到期释放
          harness.redis.map.delete(lockKey);
          harness.redis.ttlMs.delete(lockKey);
        }
      },
    });
    harness.redis.map.set(lockKey, 'other-lock');
    harness.redis.ttlMs.set(lockKey, 30_000);

    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);

    expect(sleeps).toEqual([10]);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(harness.startRuntime).toHaveBeenCalledTimes(1);
    expect(harness.startRuntime).toHaveBeenCalledWith('binding-1');
    const input = mocks.upsert.mock.calls[0][0] as Record<string, unknown>;
    expect(input).toMatchObject({
      userId: USER,
      tenantId: TENANT,
      appConnectionId: CONNECTION_ID,
      platform: 'WECHAT',
      externalUserId: 'wx-user-1',
      displayName: 'WeChat One',
      bindMethod: 'QR',
      resetWechatCursor: false,
    });
    expect(input.wechatCredentialUpdatedAt).toEqual(new Date(NOW));
    const encrypted = input.wechatCredentialEncrypted as {
      iv: string;
      ciphertext: string;
      tag: string;
    };
    expect(encrypted).toMatchObject({
      iv: expect.any(String),
      ciphertext: expect.any(String),
      tag: expect.any(String),
    });
    expect(JSON.stringify(encrypted)).not.toContain('wx-bot-secret');
    expect(JSON.parse(decrypt(encrypted))).toEqual({
      bot_token: 'wx-bot-secret',
      ilink_bot_id: 'ilink-bot-1',
      base_url: 'https://ilink.example.com/base',
    });

    const final = readSession(harness.redis);
    expect(final).toMatchObject({
      status: 'CONFIRMED',
      errorCode: null,
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(harness.redis.ttlMs.get(wechatQrKey(QR_ID))).toBe(60_000);
    expect(harness.redis.map.has(lockKey)).toBe(false);
    expect(harness.redis.map.has(wechatQrLeaseKey(QR_ID))).toBe(false);

    const serializedLogs = JSON.stringify(harness.logCalls);
    expect(serializedLogs).not.toContain('poll-token-secret');
    expect(serializedLogs).not.toContain('wx-bot-secret');
    expect(serializedLogs).not.toContain('https://ilink.example.com/base');
    expect(serializedLogs).not.toContain('bot_token');
    expect(serializedLogs).not.toContain('base_url');
  });

  it('base_url 缺失/空串/纯空白时凭据 JSON 省略该键；非空保留原值', async () => {
    const variants: Array<{ baseUrl?: string; expected?: string }> = [
      {},
      { baseUrl: undefined },
      { baseUrl: '' },
      { baseUrl: '   ' },
      { baseUrl: 'https://ilink.example.com/raw', expected: 'https://ilink.example.com/raw' },
    ];
    for (let i = 0; i < variants.length; i += 1) {
      const qrId = `qr-baseurl-${i}`;
      const variant = variants[i]!;
      const harness = createHarness({
        qrId,
        poll: vi.fn(async () => ({
          status: 'CONFIRMED',
          botToken: 'wx-bot-secret',
          ilinkBotId: null,
          externalUserId: 'wx-user-base',
          displayName: null,
          ...(variant.baseUrl !== undefined ? { baseUrl: variant.baseUrl } : {}),
        })),
      });
      await harness.poller.ensureStarted(qrId);
      await waitDone(harness.poller);
      const input = mocks.upsert.mock.calls[0][0] as Record<string, unknown>;
      const parsed = JSON.parse(decrypt(input.wechatCredentialEncrypted as never)) as Record<string, unknown>;
      expect(parsed.bot_token).toBe('wx-bot-secret');
      expect(parsed.ilink_bot_id).toBeNull();
      if (variant.expected) {
        expect(parsed.base_url).toBe(variant.expected);
      } else {
        expect(parsed, `variant index ${i} ${JSON.stringify(variant)}`).not.toHaveProperty('base_url');
      }
    }
  });

  it('冲突写 FAILED + IM_BINDING_CONFLICT；其他确认异常写 FAILED + IM_CONNECTIVITY_TEST_FAILED', async () => {
    const conflict = createHarness({
      qrId: 'qr-conflict',
      poll: vi.fn(async () => ({
        status: 'CONFIRMED',
        botToken: 'bt-conflict',
        externalUserId: 'wx-conflict',
      })),
    });
    mocks.upsert.mockRejectedValueOnce(new Error('IM_BINDING_CONFLICT'));
    await conflict.poller.ensureStarted('qr-conflict');
    await waitDone(conflict.poller);
    expect(readSession(conflict.redis, 'qr-conflict')).toMatchObject({
      status: 'FAILED',
      errorCode: 'IM_BINDING_CONFLICT',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(conflict.startRuntime).not.toHaveBeenCalled();

    const failed = createHarness({
      qrId: 'qr-confirm-fail',
      poll: vi.fn(async () => ({
        status: 'CONFIRMED',
        botToken: 'bt-fail',
        externalUserId: 'wx-fail',
      })),
    });
    mocks.upsert.mockRejectedValueOnce(new Error('CREDENTIAL_ENCRYPTION_KEY is not configured'));
    await failed.poller.ensureStarted('qr-confirm-fail');
    await waitDone(failed.poller);
    expect(readSession(failed.redis, 'qr-confirm-fail')).toMatchObject({
      status: 'FAILED',
      errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
    });
    expect(failed.redis.map.has(wechatQrLeaseKey('qr-confirm-fail'))).toBe(false);
  });

  it('终态不可覆盖：轮询期间会话被写成终态后不再 upsert/覆盖', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => {
        const current = readSession(harness.redis);
        harness.redis.map.set(
          wechatQrKey(QR_ID),
          JSON.stringify({
            ...current,
            status: 'FAILED',
            errorCode: 'IM_BINDING_CONFLICT',
            qrContent: null,
            qrImageDataUrl: null,
            pollToken: null,
          }),
        );
        return {
          status: 'CONFIRMED',
          botToken: 'bt-late',
          externalUserId: 'wx-late',
        };
      }),
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(readSession(harness.redis)).toMatchObject({
      status: 'FAILED',
      errorCode: 'IM_BINDING_CONFLICT',
    });
  });

  it('后台循环脱离请求级日志/工作区/认证 ALS 上下文', async () => {
    let capturedContext: ReturnType<typeof readContext> | null = null;
    let capturedWorkspace: ReturnType<typeof getWorkspaceContext> | undefined;
    let capturedAuth: ReturnType<typeof getRequestAuth> | undefined;
    const harness = createHarness({
      poll: vi.fn(async () => {
        capturedContext = readContext();
        capturedWorkspace = getWorkspaceContext();
        capturedAuth = getRequestAuth();
        return { status: 'EXPIRED' };
      }),
    });
    const workspace: WorkspaceContext = {
      id: 'ws-1',
      tenantId: TENANT,
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };
    const auth: RequestAuthContext = {
      user: { id: USER, tenantId: TENANT, name: 'tester' },
      workspace,
    };
    await runWithLogContext({ requestId: 'req-1', userId: 'req-user' }, () =>
      runWithRequestAuth(auth, () =>
        runWithWorkspace(workspace, () => harness.poller.ensureStarted(harness.qrId)),
      ),
    );
    await waitDone(harness.poller);
    expect(capturedContext).toEqual({ userId: USER, tenantId: TENANT });
    expect(capturedContext).not.toHaveProperty('requestId');
    expect(capturedWorkspace).toBeUndefined();
    expect(capturedAuth).toBeUndefined();
  });

  it('stopAllPollers 中止在途请求/退避且不写终态、释放租约', async () => {
    let pollStarted = false;
    let aborted = false;
    const harness = createHarness({
      poll: vi.fn(
        (_connection: unknown, _token: unknown, options: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            pollStarted = true;
            options.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      ),
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitUntil(() => pollStarted);
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(true);
    await harness.poller.stopAllPollers();
    await waitUntil(() => aborted);
    await waitDone(harness.poller);
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);
    expect(readSession(harness.redis)).toMatchObject({
      status: 'PENDING',
      errorCode: null,
      qrContent: 'https://liteapp.weixin.qq.com/q/poll-test',
      qrImageDataUrl: 'data:image/png;base64,AA',
      pollToken: 'poll-token-secret',
    });
    expect(mocks.upsert).not.toHaveBeenCalled();

    let sleepStarted = false;
    const backoff = createHarness({
      qrId: 'qr-shutdown-backoff',
      poll: vi.fn(async () => ({ status: 'PENDING', transient: true })),
      sleep: (_ms, signal) =>
        new Promise<void>((resolve) => {
          sleepStarted = true;
          signal?.addEventListener('abort', () => resolve());
        }),
    });
    await backoff.poller.ensureStarted('qr-shutdown-backoff');
    await waitUntil(() => sleepStarted);
    await backoff.poller.stopAllPollers();
    await waitDone(backoff.poller);
    expect(backoff.redis.map.has(wechatQrLeaseKey('qr-shutdown-backoff'))).toBe(false);
    expect(readSession(backoff.redis, 'qr-shutdown-backoff')).toMatchObject({
      status: 'PENDING',
      errorCode: null,
    });
  });

  it('stopPollersForConnection 以 connection-disabled 中止并立即收敛 FAILED + Im connection not enabled', async () => {
    let pollStarted = false;
    const harness = createHarness({
      poll: vi.fn(
        (_connection: unknown, _token: unknown, options: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            pollStarted = true;
            options.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitUntil(() => pollStarted);
    await harness.poller.stopPollersForConnection('other-connection');
    expect(readSession(harness.redis).status).toBe('PENDING');
    expect(harness.poller.activeQrIds()).toContain(harness.qrId);

    mocks.connection = { ...enabledConnection(), enabled: false };
    await harness.poller.stopPollersForConnection(CONNECTION_ID);
    expect(readSession(harness.redis)).toMatchObject({
      status: 'FAILED',
      errorCode: 'Im connection not enabled',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(harness.redis.ttlMs.get(wechatQrKey(harness.qrId))).toBe(60_000);
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);
    expect(harness.poller.activeQrIds()).toHaveLength(0);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('未捕获异常记录结构化日志并收敛 FAILED，不悬挂会话', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => ({ status: 'PENDING', transient: false })),
    });
    mocks.connectionError = new Error('mongo unavailable');
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    expect(harness.pollQrAuth).not.toHaveBeenCalled();
    expect(readSession(harness.redis)).toMatchObject({
      status: 'FAILED',
      errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
      qrContent: null,
      qrImageDataUrl: null,
      pollToken: null,
    });
    expect(harness.redis.map.has(wechatQrLeaseKey(harness.qrId))).toBe(false);
    expect(harness.logCalls.some((call) => call.level === 'error')).toBe(true);
    const serializedLogs = JSON.stringify(harness.logCalls);
    expect(serializedLogs).not.toContain('poll-token-secret');
  });

  it('外部持有租约时不启动本地循环；租约释放后由下一次 ensureStarted 懒接续', async () => {
    const harness = createHarness({
      poll: vi.fn(async () => ({ status: 'EXPIRED' })),
    });
    const leaseKey = wechatQrLeaseKey(harness.qrId);
    harness.redis.map.set(leaseKey, 'other-token');
    harness.redis.ttlMs.set(leaseKey, 60_000);
    await harness.poller.ensureStarted(harness.qrId);
    expect(harness.pollQrAuth).not.toHaveBeenCalled();
    expect(harness.poller.activeQrIds()).toHaveLength(0);
    expect(harness.redis.map.get(leaseKey)).toBe('other-token');

    harness.redis.map.delete(leaseKey);
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    expect(harness.pollQrAuth).toHaveBeenCalledTimes(1);
    expect(readSession(harness.redis).status).toBe('EXPIRED');
  });

  it('续租失败（租约被他人改写）停止循环且不删除他人租约、不写终态', async () => {
    const leaseKey = wechatQrLeaseKey(QR_ID);
    let sleepCount = 0;
    const harness = createHarness({
      poll: vi.fn(async () => ({ status: 'PENDING', transient: false })),
      sleep: async () => {
        sleepCount += 1;
        harness.redis.map.set(leaseKey, 'other-token');
      },
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitDone(harness.poller);
    expect(sleepCount).toBe(1);
    expect(harness.pollQrAuth).toHaveBeenCalledTimes(1);
    expect(harness.redis.map.get(leaseKey)).toBe('other-token');
    expect(readSession(harness.redis).status).toBe('PENDING');
  });

  it('stopPoller 释放自有租约并中止循环；不误删他人租约', async () => {
    let pollStarted = false;
    const harness = createHarness({
      poll: vi.fn(
        (_connection: unknown, _token: unknown, options: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            pollStarted = true;
            options.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    });
    await harness.poller.ensureStarted(harness.qrId);
    await waitUntil(() => pollStarted);
    await harness.poller.stopPoller(harness.qrId, 'terminal');
    await waitDone(harness.poller);
    expect(harness.redis.map.has(wechatQrLeaseKey(QR_ID))).toBe(false);
    expect(readSession(harness.redis).status).toBe('PENDING');

    const other = createHarness({ qrId: 'qr-other-lease' });
    other.redis.map.set(wechatQrLeaseKey('qr-other-lease'), 'other-token');
    await other.poller.stopPoller('qr-other-lease', 'terminal');
    expect(other.redis.map.get(wechatQrLeaseKey('qr-other-lease'))).toBe('other-token');

    const absent = createHarness({ qrId: 'qr-absent' });
    absent.redis.map.set(wechatQrLeaseKey('qr-absent'), 'other-token');
    await absent.poller.stopPoller('qr-absent', 'terminal');
    expect(absent.redis.map.get(wechatQrLeaseKey('qr-absent'))).toBe('other-token');
  });
});
