import crypto from 'node:crypto';
import { ROOT_CONTEXT, context as otelContext } from '@opentelemetry/api';
import type { Redis } from 'ioredis';
import { config } from '../../config/index.js';
import { getRedisClient } from '../../middleware/redis.js';
import { ImAppConnection, type ImPlatform } from '../../models/im-app-connection.js';
import { encrypt } from '../crypto.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { runWithFreshLogContext } from '../../observability/log-context.js';
import { runWithoutRequestContext } from '../workspace-context.js';
import { IM_ERRORS } from './im-errors.js';
import { getImPlatformClient } from './im-platform-registry.js';
import { imUserBindingService } from './im-user-binding-service.js';
import type { ImPlatformClient, ImQrPollResult } from './im-platform-client.js';

const log = rootLogger.child({ component: 'im-binding' });

export const WECHAT_QR_TTL_SECONDS = 300;
export const WECHAT_QR_TERMINAL_TTL_SECONDS = 60;
export const WECHAT_QR_POLL_TIMEOUT_MS = Math.max(config.imHttpTimeoutMs, 40_000);
export const WECHAT_QR_POLL_LEASE_TTL_MS = Math.max(60_000, WECHAT_QR_POLL_TIMEOUT_MS + 20_000);
export const WECHAT_QR_BACKOFF_MS = [500, 1_000, 2_000, 3_000] as const;
export const WECHAT_QR_NORMAL_PENDING_DELAY_MS = 1_000;
export const WECHAT_QR_SCANNED_DELAY_MS = 500;
export const WECHAT_QR_LOCK_RETRY_DELAY_MS = 300;
export const WECHAT_QR_CONFIRM_LOCK_TTL_SECONDS = 30;

const LEASE_RENEW_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const TOKEN_RELEASE_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
const WRITE_IF_ACTIVE_LUA = [
  "local current = redis.call('get', KEYS[1])",
  'if not current then return 0 end',
  'local ok, decoded = pcall(cjson.decode, current)',
  'if not ok then return 0 end',
  "if decoded.status == 'CONFIRMED' or decoded.status == 'EXPIRED' or decoded.status == 'FAILED' then return 0 end",
  "redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])",
  'return 1',
].join('\n');

export type WechatQrStatus = 'PENDING' | 'SCANNED' | 'CONFIRMED' | 'EXPIRED' | 'FAILED';

export interface StoredQrSession {
  userId: string;
  tenantId: string;
  appConnectionId: string;
  status: WechatQrStatus;
  qrContent: string | null;
  qrImageDataUrl: string | null;
  /** 内部轮询 token（上游 qrcode），仅存 Redis；终态清空，永不投影/记日志 */
  pollToken?: string | null;
  expiresAt: string;
  errorCode: string | null;
}

export interface WechatQrAuthPayload {
  qrId: string;
  status: WechatQrStatus;
  qrContent: string | null;
  qrImageDataUrl: string | null;
  expiresAt: string;
  errorCode: string | null;
}

export function wechatQrKey(qrId: string): string {
  return `im:wechat:qr:${qrId}`;
}

export function wechatQrLeaseKey(qrId: string): string {
  return `im:wechat:qr:poll-lease:${qrId}`;
}

export function wechatQrLockKey(qrId: string): string {
  return `im:wechat:qr:lock:${qrId}`;
}

export function isTerminalQrStatus(status: WechatQrStatus): boolean {
  return status === 'CONFIRMED' || status === 'EXPIRED' || status === 'FAILED';
}

export function remainingTtlSeconds(expiresAt: string, nowMs: number): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - nowMs) / 1_000));
}

export function buildTerminalSession(
  session: StoredQrSession,
  status: 'CONFIRMED' | 'EXPIRED' | 'FAILED',
  errorCode: string | null,
): StoredQrSession {
  return {
    ...session,
    status,
    errorCode,
    qrContent: null,
    qrImageDataUrl: null,
    pollToken: null,
  };
}

export async function readQrSession(redis: Redis, qrId: string): Promise<StoredQrSession | null> {
  try {
    const raw = await redis.get(wechatQrKey(qrId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredQrSession;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** 仅在当前会话仍存在且非终态时写入（终态不可覆盖；并发终态竞争原子拒绝）。 */
export async function writeQrSessionIfActive(
  redis: Redis,
  qrId: string,
  session: StoredQrSession,
  ttlSeconds: number,
): Promise<boolean> {
  const result = await redis.eval(
    WRITE_IF_ACTIVE_LUA,
    1,
    wechatQrKey(qrId),
    JSON.stringify(session),
    String(Math.max(1, Math.ceil(ttlSeconds))),
  );
  return Number(result) === 1;
}

/** 将非终态会话收敛为终态；若已被他方写成终态则返回最新缓存（不覆盖终态）。 */
export async function convergeTerminalSession(
  redis: Redis,
  qrId: string,
  session: StoredQrSession,
  status: 'CONFIRMED' | 'EXPIRED' | 'FAILED',
  errorCode: string | null,
  terminalTtlSeconds = WECHAT_QR_TERMINAL_TTL_SECONDS,
): Promise<StoredQrSession> {
  const terminal = buildTerminalSession(session, status, errorCode);
  try {
    const written = await writeQrSessionIfActive(redis, qrId, terminal, terminalTtlSeconds);
    if (written) return terminal;
    const latest = await readQrSession(redis, qrId);
    return latest ?? terminal;
  } catch {
    return terminal;
  }
}

const SESSION_FAILURE_CODES = new Set<string>([
  IM_ERRORS.connectivityTestFailed,
  IM_ERRORS.bindingConflict,
  IM_ERRORS.connectionNotEnabled,
]);

function normalizeFailureCode(code?: string | null): string {
  return code && SESSION_FAILURE_CODES.has(code) ? code : IM_ERRORS.connectivityTestFailed;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type WechatQrAbortReason = 'shutdown' | 'connection-disabled' | 'terminal';

export interface PollerLogger {
  debug: (...args: unknown[]) => unknown;
  info: (...args: unknown[]) => unknown;
  warn: (...args: unknown[]) => unknown;
  error: (...args: unknown[]) => unknown;
}

export interface WechatQrPollerDeps {
  redisFactory?: () => Redis;
  logger?: PollerLogger;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomToken?: () => string;
  pollTimeoutMs?: number;
  leaseTtlMs?: number;
  backoffMs?: readonly number[];
  normalPendingDelayMs?: number;
  scannedDelayMs?: number;
  lockRetryDelayMs?: number;
  lockTtlSeconds?: number;
  terminalTtlSeconds?: number;
  platformClient?: () => Pick<ImPlatformClient, 'pollQrAuth'>;
  startRuntime?: (bindingId: string) => Promise<void>;
}

interface LocalPollerEntry {
  token: string;
  connectionId: string;
  abortController: AbortController;
  abortReason: WechatQrAbortReason | null;
  loopPromise: Promise<void>;
}

export class WechatQrPoller {
  private readonly log: PollerLogger;
  private readonly redisFactory: () => Redis;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomToken: () => string;
  private readonly leaseTtlMs: number;
  private readonly backoffMs: readonly number[];
  private readonly normalPendingDelayMs: number;
  private readonly scannedDelayMs: number;
  private readonly lockRetryDelayMs: number;
  private readonly lockTtlSeconds: number;
  private readonly terminalTtlSeconds: number;
  private readonly platformClientFactory: () => Pick<ImPlatformClient, 'pollQrAuth'>;
  private readonly startRuntime: (bindingId: string) => Promise<void>;
  private readonly entries = new Map<string, LocalPollerEntry>();

  constructor(deps: WechatQrPollerDeps = {}) {
    this.log = deps.logger ?? log;
    this.redisFactory = deps.redisFactory ?? (() => getRedisClient());
    this.now = deps.now ?? (() => Date.now());
    this.sleepFn = deps.sleep ?? defaultSleep;
    this.randomToken = deps.randomToken ?? (() => crypto.randomBytes(12).toString('hex'));
    const pollTimeoutMs = deps.pollTimeoutMs ?? WECHAT_QR_POLL_TIMEOUT_MS;
    this.leaseTtlMs = deps.leaseTtlMs ?? (deps.pollTimeoutMs ? Math.max(60_000, pollTimeoutMs + 20_000) : WECHAT_QR_POLL_LEASE_TTL_MS);
    this.backoffMs = deps.backoffMs ?? WECHAT_QR_BACKOFF_MS;
    this.normalPendingDelayMs = deps.normalPendingDelayMs ?? WECHAT_QR_NORMAL_PENDING_DELAY_MS;
    this.scannedDelayMs = deps.scannedDelayMs ?? WECHAT_QR_SCANNED_DELAY_MS;
    this.lockRetryDelayMs = deps.lockRetryDelayMs ?? WECHAT_QR_LOCK_RETRY_DELAY_MS;
    this.lockTtlSeconds = deps.lockTtlSeconds ?? WECHAT_QR_CONFIRM_LOCK_TTL_SECONDS;
    this.terminalTtlSeconds = deps.terminalTtlSeconds ?? WECHAT_QR_TERMINAL_TTL_SECONDS;
    this.platformClientFactory = deps.platformClient ?? (() => getImPlatformClient('WECHAT'));
    this.startRuntime =
      deps.startRuntime ??
      (async (bindingId: string) => {
        const mod = await import('./im-bootstrap.js');
        await mod.startImWechatRuntime?.(bindingId);
      });
  }

  /** 已注册的本地活跃轮询器 qrId（测试/诊断用）。 */
  activeQrIds(): string[] {
    return [...this.entries.keys()];
  }

  private redis(): Redis {
    return this.redisFactory();
  }

  private acquireLease(qrId: string, token: string): Promise<boolean> {
    return this.redis()
      .set(wechatQrLeaseKey(qrId), token, 'PX', this.leaseTtlMs, 'NX')
      .then((result) => result === 'OK')
      .catch((err) => {
        this.log.warn({ err, qrId }, 'wechat qr poll lease acquire failed');
        return false;
      });
  }

  private async renewLease(qrId: string, token: string): Promise<boolean> {
    try {
      const result = await this.redis().eval(
        LEASE_RENEW_LUA,
        1,
        wechatQrLeaseKey(qrId),
        token,
        String(this.leaseTtlMs),
      );
      return Number(result) === 1;
    } catch (err) {
      this.log.warn({ err, qrId }, 'wechat qr poll lease renew failed');
      return false;
    }
  }

  private async releaseLease(qrId: string, token: string): Promise<void> {
    try {
      await this.redis().eval(TOKEN_RELEASE_LUA, 1, wechatQrLeaseKey(qrId), token);
    } catch (err) {
      this.log.warn({ err, qrId }, 'wechat qr poll lease release failed');
    }
  }

  private async leaseHolder(qrId: string): Promise<string | null> {
    try {
      return await this.redis().get(wechatQrLeaseKey(qrId));
    } catch {
      return null;
    }
  }

  private async releaseLock(lockKey: string, lockToken: string): Promise<void> {
    try {
      await this.redis().eval(TOKEN_RELEASE_LUA, 1, lockKey, lockToken);
    } catch {
      // best-effort release（TTL 30s 兜底）
    }
  }

  private async read(qrId: string): Promise<StoredQrSession | null> {
    return readQrSession(this.redis(), qrId);
  }

  private async convergePotentialTerminal(
    qrId: string,
    session: StoredQrSession,
    status: 'CONFIRMED' | 'EXPIRED' | 'FAILED',
    errorCode: string | null,
  ): Promise<StoredQrSession> {
    return convergeTerminalSession(
      this.redis(),
      qrId,
      session,
      status,
      errorCode,
      this.terminalTtlSeconds,
    );
  }

  private backoffFor(attempt: number): number {
    if (this.backoffMs.length === 0) return 0;
    return this.backoffMs[Math.min(attempt, this.backoffMs.length - 1)]!;
  }

  private async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    await this.sleepFn(ms, signal);
  }

  /**
   * 确保指定会话说有单飞后台轮询：本地已有活跃循环直接返回；否则尝试获取 Redis 租约，
   * 成功后异步启动循环（不等待上游/循环完成）。
   */
  async ensureStarted(qrId: string, sessionInput?: StoredQrSession): Promise<void> {
    if (this.entries.has(qrId)) return;
    const session = sessionInput ?? (await this.read(qrId));
    if (!session) return;
    if (isTerminalQrStatus(session.status)) return;
    if (!session.pollToken) return;
    if (Date.parse(session.expiresAt) <= this.now()) return;

    const token = this.randomToken();
    const acquired = await this.acquireLease(qrId, token);
    if (!acquired) return;
    if (this.entries.has(qrId)) {
      await this.releaseLease(qrId, token);
      return;
    }

    const entry: LocalPollerEntry = {
      token,
      connectionId: session.appConnectionId,
      abortController: new AbortController(),
      abortReason: null,
      loopPromise: Promise.resolve(),
    };
    this.entries.set(qrId, entry);
    entry.loopPromise = this.runDetachedLoop(qrId, session, entry);
    void entry.loopPromise.catch(() => undefined);
  }

  /** 停止单个 qrId 的本地轮询器（terminal 时比较释放租约）；不写会话状态。 */
  async stopPoller(qrId: string, reason: WechatQrAbortReason = 'terminal'): Promise<void> {
    const entry = this.entries.get(qrId);
    if (!entry) return;
    entry.abortReason = reason;
    entry.abortController.abort();
    this.entries.delete(qrId);
    if (reason === 'terminal') {
      await this.releaseLease(qrId, entry.token);
    }
  }

  /**
   * 接入停用/删除：中止该接入下所有本地 QR 轮询器，并立即把非终态会话收敛为
   * `FAILED + Im connection not enabled`、清展示字段、TTL 60s，随后释放租约。
   */
  async stopPollersForConnection(connectionId: string): Promise<void> {
    const targets = [...this.entries.entries()].filter(
      ([, entry]) => entry.connectionId === connectionId,
    );
    if (targets.length === 0) return;
    for (const [qrId, entry] of targets) {
      entry.abortReason = 'connection-disabled';
      entry.abortController.abort();
      this.entries.delete(qrId);
    }
    for (const [qrId, entry] of targets) {
      await this.finalizeConnectionDisabled(qrId);
      await this.releaseLease(qrId, entry.token);
    }
  }

  /** 进程关闭：中止全部本地轮询器并释放租约；不写终态（不误伤在途请求会话）。 */
  async stopAllPollers(): Promise<void> {
    const targets = [...this.entries.entries()];
    for (const [qrId, entry] of targets) {
      entry.abortReason = 'shutdown';
      entry.abortController.abort();
      this.entries.delete(qrId);
    }
    for (const [qrId, entry] of targets) {
      await this.releaseLease(qrId, entry.token);
    }
  }

  async resetForTests(): Promise<void> {
    await this.stopAllPollers();
    this.entries.clear();
  }

  private async finalizeConnectionDisabled(qrId: string): Promise<void> {
    try {
      const latest = await this.read(qrId);
      if (!latest || isTerminalQrStatus(latest.status)) return;
      // 立即复核接入（_id + tenantId + deletedAt:null 且 enabled）；若已被重新启用则保留非终态等待读路径懒接续
      try {
        const connection = await ImAppConnection.findOne({
          _id: latest.appConnectionId,
          tenantId: latest.tenantId,
          deletedAt: null,
        }).lean();
        if (connection && connection.enabled && connection.platform === 'WECHAT') {
          return;
        }
      } catch {
        // 复核失败时按停用停轮询 fail-safe 收敛，避免会话悬挂
      }
      await writeQrSessionIfActive(
        this.redis(),
        qrId,
        buildTerminalSession(latest, 'FAILED', IM_ERRORS.connectionNotEnabled),
        this.terminalTtlSeconds,
      );
      this.log.warn(
        {
          qrId,
          userId: latest.userId,
          tenantId: latest.tenantId,
          connectionId: latest.appConnectionId,
          status: 'FAILED',
          errorCode: IM_ERRORS.connectionNotEnabled,
        },
        'wechat qr connection disabled; poller stopped',
      );
    } catch (err) {
      this.log.warn({ err, qrId }, 'wechat qr finalize connection-disabled failed');
    }
  }

  private async runDetachedLoop(
    qrId: string,
    session: StoredQrSession,
    entry: LocalPollerEntry,
  ): Promise<void> {
    try {
      await runWithFreshLogContext(
        { userId: session.userId, tenantId: session.tenantId },
        () =>
          runWithoutRequestContext(() =>
            otelContext.with(ROOT_CONTEXT, async () => {
              try {
                await this.loop(qrId, session, entry);
              } catch (err) {
                await this.handleUnexpectedLoopError(qrId, session, entry, err);
              }
            }),
          ),
      );
    } finally {
      await this.releaseLease(qrId, entry.token);
      const current = this.entries.get(qrId);
      if (current === entry) this.entries.delete(qrId);
    }
  }

  private async handleUnexpectedLoopError(
    qrId: string,
    session: StoredQrSession,
    entry: LocalPollerEntry,
    err: unknown,
  ): Promise<void> {
    this.log.error(
      {
        err,
        qrId,
        userId: session.userId,
        tenantId: session.tenantId,
        connectionId: session.appConnectionId,
      },
      'wechat qr poller loop failed unexpectedly',
    );
    if (entry.abortReason === 'shutdown' || entry.abortReason === 'terminal') return;
    if (entry.abortReason === 'connection-disabled') {
      await this.finalizeConnectionDisabled(qrId);
      return;
    }
    try {
      const latest = await this.read(qrId);
      if (!latest || isTerminalQrStatus(latest.status)) return;
      await this.convergePotentialTerminal(
        qrId,
        latest,
        'FAILED',
        IM_ERRORS.connectivityTestFailed,
      );
    } catch (convergeErr) {
      this.log.warn({ err: convergeErr, qrId }, 'wechat qr converge after unexpected error failed');
    }
  }

  private async loop(
    qrId: string,
    session: StoredQrSession,
    entry: LocalPollerEntry,
  ): Promise<void> {
    let transientAttempt = 0;

    while (true) {
      if (entry.abortReason === 'shutdown' || entry.abortReason === 'terminal') return;
      if (entry.abortReason === 'connection-disabled') {
        await this.finalizeConnectionDisabled(qrId);
        return;
      }

      const latest = await this.read(qrId);
      if (!latest) {
        this.log.info(
          {
            qrId,
            userId: session.userId,
            tenantId: session.tenantId,
            connectionId: session.appConnectionId,
          },
          'wechat qr session missing; stopping poller',
        );
        return;
      }
      const fields = {
        qrId,
        userId: latest.userId,
        tenantId: latest.tenantId,
        connectionId: latest.appConnectionId,
      };
      if (isTerminalQrStatus(latest.status)) {
        this.log.info({ ...fields, status: latest.status }, 'wechat qr session terminal; stopping poller');
        return;
      }
      if (Date.parse(latest.expiresAt) <= this.now()) {
        const terminal = await this.convergePotentialTerminal(
          qrId,
          latest,
          'EXPIRED',
          IM_ERRORS.qrAuthExpired,
        );
        this.log.info(
          { ...fields, status: terminal.status, errorCode: terminal.errorCode },
          'wechat qr session expired',
        );
        return;
      }
      if (!latest.pollToken) {
        const terminal = await this.convergePotentialTerminal(
          qrId,
          latest,
          'EXPIRED',
          IM_ERRORS.qrAuthExpired,
        );
        this.log.info(
          { ...fields, status: terminal.status, errorCode: terminal.errorCode },
          'wechat qr legacy session expired',
        );
        return;
      }

      const connection = await ImAppConnection.findOne({
        _id: latest.appConnectionId,
        tenantId: latest.tenantId,
        deletedAt: null,
      }).lean();
      if (!connection || !connection.enabled || connection.platform !== 'WECHAT') {
        const terminal = await this.convergePotentialTerminal(
          qrId,
          latest,
          'FAILED',
          IM_ERRORS.connectionNotEnabled,
        );
        this.log.warn(
          { ...fields, status: terminal.status, errorCode: terminal.errorCode },
          'wechat qr connection disabled; stopping poller',
        );
        return;
      }

      const renewed = await this.renewLease(qrId, entry.token);
      if (!renewed) {
        this.log.info(fields, 'wechat qr poll lease lost; stopping local poller');
        return;
      }
      if (entry.abortReason === 'shutdown' || entry.abortReason === 'terminal') return;
      if (entry.abortReason === 'connection-disabled') {
        await this.finalizeConnectionDisabled(qrId);
        return;
      }

      const startedAt = this.now();
      let polled: ImQrPollResult;
      try {
        const client = this.platformClientFactory();
        polled =
          typeof client.pollQrAuth === 'function'
            ? await client.pollQrAuth(connection as never, latest.pollToken, {
                signal: entry.abortController.signal,
              })
            : { status: 'PENDING', transient: true };
      } catch (err) {
        this.log.warn({ ...fields, err }, 'wechat qr poll request failed');
        polled = { status: 'PENDING', transient: true };
      }
      this.log.debug(
        {
          ...fields,
          status: polled.status,
          transient: Boolean(polled.transient),
          durationMs: Math.max(0, this.now() - startedAt),
        },
        'wechat qr poll round',
      );

      if (entry.abortReason === 'shutdown' || entry.abortReason === 'terminal') return;
      if (entry.abortReason === 'connection-disabled') {
        await this.finalizeConnectionDisabled(qrId);
        return;
      }

      const current = await this.read(qrId);
      if (!current) return;
      if (isTerminalQrStatus(current.status)) return;
      if (Date.parse(current.expiresAt) <= this.now()) {
        await this.convergePotentialTerminal(qrId, current, 'EXPIRED', IM_ERRORS.qrAuthExpired);
        return;
      }
      if (!current.pollToken) {
        await this.convergePotentialTerminal(qrId, current, 'EXPIRED', IM_ERRORS.qrAuthExpired);
        return;
      }
      const holder = await this.leaseHolder(qrId);
      if (holder !== entry.token) {
        this.log.info(fields, 'wechat qr poll lease lost before write; stopping local poller');
        return;
      }

      if (polled.status === 'PENDING') {
        if (polled.transient === true) {
          const delay = this.backoffFor(transientAttempt);
          transientAttempt += 1;
          this.log.debug({ ...fields, delayMs: delay }, 'wechat qr transient poll error; backing off');
          await this.sleep(delay, entry.abortController.signal);
        } else {
          transientAttempt = 0;
          const delay =
            current.status === 'SCANNED' ? this.scannedDelayMs : this.normalPendingDelayMs;
          await this.sleep(delay, entry.abortController.signal);
        }
        continue;
      }

      if (polled.status === 'SCANNED') {
        transientAttempt = 0;
        if (current.status !== 'SCANNED') {
          const updated: StoredQrSession = { ...current, status: 'SCANNED', errorCode: null };
          const written = await writeQrSessionIfActive(
            this.redis(),
            qrId,
            updated,
            remainingTtlSeconds(current.expiresAt, this.now()),
          );
          if (!written) return;
          this.log.info({ ...fields, status: 'SCANNED' }, 'wechat qr session scanned');
        }
        await this.sleep(this.scannedDelayMs, entry.abortController.signal);
        continue;
      }

      if (polled.status === 'EXPIRED') {
        const terminal = await this.convergePotentialTerminal(
          qrId,
          current,
          'EXPIRED',
          IM_ERRORS.qrAuthExpired,
        );
        this.log.info(
          { ...fields, status: terminal.status, errorCode: terminal.errorCode },
          'wechat qr platform expired',
        );
        return;
      }

      if (polled.status === 'FAILED') {
        const errorCode = normalizeFailureCode(polled.errorCode);
        const terminal = await this.convergePotentialTerminal(
          qrId,
          current,
          'FAILED',
          errorCode,
        );
        this.log.warn(
          { ...fields, status: terminal.status, errorCode },
          'wechat qr platform rejected',
        );
        return;
      }

      if (
        !polled.botToken ||
        !polled.botToken.trim() ||
        !polled.externalUserId ||
        !polled.externalUserId.trim()
      ) {
        const terminal = await this.convergePotentialTerminal(
          qrId,
          current,
          'FAILED',
          IM_ERRORS.connectivityTestFailed,
        );
        this.log.warn(
          { ...fields, status: terminal.status, errorCode: IM_ERRORS.connectivityTestFailed },
          'wechat qr confirm fields incomplete',
        );
        return;
      }

      await this.confirmWithLock(qrId, current, polled, entry, connection as Record<string, unknown>);
      return;
    }
  }

  private async confirmWithLock(
    qrId: string,
    initialSession: StoredQrSession,
    polled: ImQrPollResult,
    entry: LocalPollerEntry,
    connection: Record<string, unknown>,
  ): Promise<void> {
    let current = initialSession;
    const fields = () => ({
      qrId,
      userId: current.userId,
      tenantId: current.tenantId,
      connectionId: current.appConnectionId,
    });

    while (true) {
      if (entry.abortReason === 'shutdown' || entry.abortReason === 'terminal') return;
      if (entry.abortReason === 'connection-disabled') {
        await this.finalizeConnectionDisabled(qrId);
        return;
      }

      const latest = await this.read(qrId);
      if (!latest) return;
      current = latest;
      if (isTerminalQrStatus(current.status)) return;
      if (Date.parse(current.expiresAt) <= this.now()) {
        await this.convergePotentialTerminal(qrId, current, 'EXPIRED', IM_ERRORS.qrAuthExpired);
        return;
      }
      if (!current.pollToken) {
        await this.convergePotentialTerminal(qrId, current, 'EXPIRED', IM_ERRORS.qrAuthExpired);
        return;
      }

      const lockKey = wechatQrLockKey(qrId);
      const lockToken = this.randomToken();
      let locked = false;
      try {
        const acquired = await this.redis().set(
          lockKey,
          lockToken,
          'EX',
          this.lockTtlSeconds,
          'NX',
        );
        locked = acquired === 'OK';
      } catch (err) {
        this.log.warn({ ...fields(), err }, 'wechat qr confirm lock unavailable');
        locked = false;
      }
      if (!locked) {
        this.log.debug(fields(), 'wechat qr confirm lock busy; retrying');
        await this.sleep(this.lockRetryDelayMs, entry.abortController.signal);
        continue;
      }

      try {
        const lockedLatest = await this.read(qrId);
        if (!lockedLatest) return;
        current = lockedLatest;
        if (isTerminalQrStatus(current.status)) return;
        if (Date.parse(current.expiresAt) <= this.now()) {
          await this.convergePotentialTerminal(qrId, current, 'EXPIRED', IM_ERRORS.qrAuthExpired);
          return;
        }
        if (entry.abortReason === 'shutdown' || entry.abortReason === 'terminal') return;
        if (entry.abortReason === 'connection-disabled') {
          await this.finalizeConnectionDisabled(qrId);
          return;
        }
        const holder = await this.leaseHolder(qrId);
        if (holder !== entry.token) return;

        const credentialPlain: Record<string, unknown> = {
          bot_token: polled.botToken,
          ilink_bot_id: polled.ilinkBotId ?? null,
        };
        if (typeof polled.baseUrl === 'string' && polled.baseUrl.trim()) {
          credentialPlain.base_url = polled.baseUrl;
        }
        const credentialEncrypted = encrypt(JSON.stringify(credentialPlain));

        let bindingId: string;
        try {
          const binding = await imUserBindingService.upsertActiveBinding({
            userId: current.userId,
            tenantId: current.tenantId,
            appConnectionId: current.appConnectionId,
            platform: connection.platform as ImPlatform,
            externalUserId: polled.externalUserId as string,
            displayName: polled.displayName ?? null,
            bindMethod: 'QR',
            wechatCredentialEncrypted: credentialEncrypted,
            wechatCredentialUpdatedAt: new Date(this.now()),
            resetWechatCursor: false,
          });
          bindingId = binding.id;
        } catch (err) {
          const reason =
            (err as { message?: string })?.message === IM_ERRORS.bindingConflict
              ? IM_ERRORS.bindingConflict
              : IM_ERRORS.connectivityTestFailed;
          await this.convergePotentialTerminal(qrId, current, 'FAILED', reason);
          this.log.warn(
            { ...fields(), err, errorCode: reason },
            reason === IM_ERRORS.bindingConflict
              ? 'wechat qr binding conflict'
              : 'wechat qr confirm failed',
          );
          return;
        }

        const confirmed = buildTerminalSession(current, 'CONFIRMED', null);
        await writeQrSessionIfActive(this.redis(), qrId, confirmed, this.terminalTtlSeconds);
        this.log.info({ ...fields(), bindingId, status: 'CONFIRMED' }, 'wechat qr binding confirmed');

        try {
          await this.startRuntime(bindingId);
        } catch (err) {
          this.log.warn({ ...fields(), bindingId, err }, 'wechat qr start runtime failed');
        }
        return;
      } finally {
        await this.releaseLock(lockKey, lockToken);
      }
    }
  }
}

export const wechatQrPoller = new WechatQrPoller();
