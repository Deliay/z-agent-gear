import mongoose from 'mongoose';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { ImAppConnection } from '../../models/im-app-connection.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { IM_ERRORS, IM_INTERNAL_REASONS, createImError } from './im-errors.js';
import { getImPlatformClient } from './im-platform-registry.js';
import type { ImPlatformClient } from './im-platform-client.js';
import { renderWechatQrImageDataUrl } from './wechat-qr-renderer.js';
import {
  WECHAT_QR_TTL_SECONDS,
  WechatQrPoller,
  convergeTerminalSession,
  isTerminalQrStatus,
  readQrSession,
  wechatQrKey,
  type StoredQrSession,
  type WechatQrAuthPayload,
  type WechatQrStatus,
} from './wechat-qr-poller.js';

export { WECHAT_QR_TTL_SECONDS, wechatQrKey };
export type { StoredQrSession, WechatQrAuthPayload, WechatQrStatus };

const log = rootLogger.child({ component: 'im-binding' });

export type WechatQrPollerLike = Pick<
  WechatQrPoller,
  'ensureStarted' | 'stopPoller' | 'stopAllPollers' | 'stopPollersForConnection' | 'resetForTests'
>;

export interface WechatQrAuthServiceOptions {
  redisFactory?: () => Redis;
  now?: () => number;
  renderer?: (qrContent: string | null | undefined) => Promise<string | null>;
  poller?: WechatQrPollerLike;
  platformClient?: () => Pick<ImPlatformClient, 'startQrAuth' | 'pollQrAuth'>;
}

export class WechatQrAuthService {
  private readonly redisFactory: () => Redis;
  private readonly now: () => number;
  private readonly renderer: (qrContent: string | null | undefined) => Promise<string | null>;
  private readonly platformClient: () => Pick<ImPlatformClient, 'startQrAuth' | 'pollQrAuth'>;
  private readonly poller: WechatQrPollerLike;

  constructor(redisFactoryOrOptions: (() => Redis) | WechatQrAuthServiceOptions = {}) {
    const options: WechatQrAuthServiceOptions =
      typeof redisFactoryOrOptions === 'function'
        ? { redisFactory: redisFactoryOrOptions }
        : redisFactoryOrOptions;
    this.redisFactory = options.redisFactory ?? (() => getRedisClient());
    this.now = options.now ?? (() => Date.now());
    this.renderer = options.renderer ?? renderWechatQrImageDataUrl;
    this.platformClient =
      options.platformClient ?? (() => getImPlatformClient('WECHAT'));
    this.poller =
      options.poller ??
      new WechatQrPoller({
        redisFactory: this.redisFactory,
        now: this.now,
        platformClient: options.platformClient as
          | (() => Pick<ImPlatformClient, 'pollQrAuth'>)
          | undefined,
      });
  }

  private async storeNewSession(
    qrId: string,
    session: StoredQrSession,
    ttlSeconds = WECHAT_QR_TTL_SECONDS,
  ): Promise<void> {
    await this.redisFactory().set(
      wechatQrKey(qrId),
      JSON.stringify(session),
      'EX',
      ttlSeconds,
    );
  }

  private async read(qrId: string): Promise<StoredQrSession | null> {
    return readQrSession(this.redisFactory(), qrId);
  }

  private toPayload(qrId: string, session: StoredQrSession): WechatQrAuthPayload {
    const showQr = session.status === 'PENDING';
    return {
      qrId,
      status: session.status,
      qrContent: showQr ? session.qrContent : null,
      qrImageDataUrl: showQr ? session.qrImageDataUrl : null,
      expiresAt: session.expiresAt,
      errorCode: session.errorCode ?? null,
    };
  }

  async start(
    userId: string,
    tenantId: string,
    appConnectionId: string,
  ): Promise<WechatQrAuthPayload> {
    const connection = await ImAppConnection.findOne({
      _id: appConnectionId,
      tenantId,
      deletedAt: null,
    });
    if (!connection) throw createImError(IM_ERRORS.connectionNotFound);
    if (connection.platform !== 'WECHAT') throw createImError(IM_ERRORS.notSupported);
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);

    const connectionRaw =
      typeof (connection as { toObject?: () => unknown }).toObject === 'function'
        ? ((connection as unknown as { toObject: () => unknown }).toObject() as Record<string, unknown>)
        : (connection as unknown as Record<string, unknown>);
    const client = this.platformClient();
    const result =
      typeof client.startQrAuth === 'function'
        ? await client.startQrAuth(connectionRaw as never)
        : undefined;
    if (
      !result ||
      !result.ok ||
      typeof result.qrContent !== 'string' ||
      !result.qrContent.trim() ||
      typeof result.pollToken !== 'string' ||
      !result.pollToken.trim()
    ) {
      throw createImError(IM_ERRORS.qrAuthNotFound);
    }

    let qrImageDataUrl: string | null = null;
    try {
      qrImageDataUrl = await this.renderer(result.qrContent);
    } catch {
      qrImageDataUrl = null;
    }
    if (!qrImageDataUrl) {
      log.warn(
        {
          userId,
          tenantId,
          connectionId: appConnectionId,
          reason: IM_INTERNAL_REASONS.IM_QR_AUTH_GENERATE_FAILED,
        },
        'wechat qr render failed',
      );
      throw createImError(IM_ERRORS.qrAuthNotFound);
    }

    const qrId = new mongoose.Types.ObjectId().toString();
    const expiresAt = new Date(this.now() + WECHAT_QR_TTL_SECONDS * 1_000).toISOString();
    const session: StoredQrSession = {
      userId,
      tenantId,
      appConnectionId: String(connection._id),
      status: 'PENDING',
      qrContent: result.qrContent,
      qrImageDataUrl,
      pollToken: result.pollToken,
      expiresAt,
      errorCode: null,
    };
    await this.storeNewSession(qrId, session);
    log.info(
      {
        qrId,
        userId,
        tenantId,
        connectionId: session.appConnectionId,
        status: 'PENDING',
      },
      'wechat qr session created',
    );

    try {
      await this.poller.ensureStarted(qrId, session);
    } catch (err) {
      log.warn(
        { err, qrId, userId, tenantId, connectionId: session.appConnectionId },
        'wechat qr poller start failed',
      );
    }
    return this.toPayload(qrId, session);
  }

  async getSession(
    userId: string,
    tenantId: string,
    qrId: string,
  ): Promise<WechatQrAuthPayload> {
    const session = await this.read(qrId);
    if (!session || session.userId !== userId || session.tenantId !== tenantId) {
      throw createImError(IM_ERRORS.qrAuthNotFound);
    }
    if (isTerminalQrStatus(session.status)) {
      return this.toPayload(qrId, session);
    }
    if (Date.parse(session.expiresAt) <= this.now() || !session.pollToken) {
      const terminal = await convergeTerminalSession(
        this.redisFactory(),
        qrId,
        session,
        'EXPIRED',
        IM_ERRORS.qrAuthExpired,
      );
      try {
        await this.poller.stopPoller(qrId, 'terminal');
      } catch {
        // best-effort
      }
      log.info(
        {
          qrId,
          userId,
          tenantId,
          connectionId: session.appConnectionId,
          status: 'EXPIRED',
          errorCode: IM_ERRORS.qrAuthExpired,
        },
        'wechat qr session expired on read',
      );
      return this.toPayload(qrId, terminal);
    }

    try {
      await this.poller.ensureStarted(qrId, session);
    } catch (err) {
      log.warn(
        { err, qrId, userId, tenantId, connectionId: session.appConnectionId },
        'wechat qr poller ensure failed',
      );
    }
    return this.toPayload(qrId, session);
  }

  async stopAllPollers(): Promise<void> {
    await this.poller.stopAllPollers();
  }

  async stopPollersForConnection(connectionId: string): Promise<void> {
    await this.poller.stopPollersForConnection(connectionId);
  }

  async stopPoller(qrId: string): Promise<void> {
    await this.poller.stopPoller(qrId, 'terminal');
  }

  async resetForTests(): Promise<void> {
    await this.poller.resetForTests();
  }
}

export const wechatQrAuthService = new WechatQrAuthService();
