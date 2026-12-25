import crypto from 'node:crypto';
import mongoose from 'mongoose';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { ImAppConnection, type ImPlatform } from '../../models/im-app-connection.js';
import { encrypt } from '../crypto.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { IM_ERRORS, createImError } from './im-errors.js';
import { getImPlatformClient } from './im-platform-registry.js';
import { imUserBindingService } from './im-user-binding-service.js';

const log = rootLogger.child({ component: 'im-binding' });

export const WECHAT_QR_TTL_SECONDS = 300;

export function wechatQrKey(qrId: string): string {
  return `im:wechat:qr:${qrId}`;
}

export type WechatQrStatus = 'PENDING' | 'SCANNED' | 'CONFIRMED' | 'EXPIRED' | 'FAILED';

interface StoredQrSession {
  userId: string;
  tenantId: string;
  appConnectionId: string;
  status: WechatQrStatus;
  qrContent: string | null;
  qrImageDataUrl: string | null;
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

export class WechatQrAuthService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  private async store(qrId: string, session: StoredQrSession, ttlSeconds = WECHAT_QR_TTL_SECONDS): Promise<void> {
    await this.redisFactory().set(wechatQrKey(qrId), JSON.stringify(session), 'EX', ttlSeconds);
  }

  private async read(qrId: string): Promise<StoredQrSession | null> {
    try {
      const raw = await this.redisFactory().get(wechatQrKey(qrId));
      if (!raw) return null;
      return JSON.parse(raw) as StoredQrSession;
    } catch {
      return null;
    }
  }

  private toPayload(qrId: string, session: StoredQrSession): WechatQrAuthPayload {
    return {
      qrId,
      status: session.status,
      qrContent: session.status === 'PENDING' ? session.qrContent : null,
      qrImageDataUrl: session.status === 'PENDING' ? session.qrImageDataUrl : null,
      expiresAt: session.expiresAt,
      errorCode: session.errorCode ?? null,
    };
  }

  async start(userId: string, tenantId: string, appConnectionId: string): Promise<WechatQrAuthPayload> {
    const connection = await ImAppConnection.findOne({
      _id: appConnectionId,
      tenantId,
      deletedAt: null,
    });
    if (!connection) throw createImError(IM_ERRORS.connectionNotFound);
    if (connection.platform !== 'WECHAT') throw createImError(IM_ERRORS.notSupported);
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);
    const client = getImPlatformClient('WECHAT');
    const result = await client.startQrAuth?.(connection.toObject() as never);
    if (!result || !result.ok || !result.qrContent) {
      throw createImError(IM_ERRORS.qrAuthNotFound);
    }
    const id = new mongoose.Types.ObjectId().toString();
    const expiresAt = new Date(Date.now() + WECHAT_QR_TTL_SECONDS * 1000).toISOString();
    await this.store(id, {
      userId,
      tenantId,
      appConnectionId: String(connection._id),
      status: 'PENDING',
      qrContent: result.qrContent,
      qrImageDataUrl: result.qrImageDataUrl ?? null,
      expiresAt,
      errorCode: null,
    });
    return {
      qrId: id,
      status: 'PENDING',
      qrContent: result.qrContent,
      qrImageDataUrl: result.qrImageDataUrl ?? null,
      expiresAt,
      errorCode: null,
    };
  }

  async getSession(userId: string, tenantId: string, qrId: string): Promise<WechatQrAuthPayload> {
    const session = await this.read(qrId);
    if (!session || session.userId !== userId || session.tenantId !== tenantId) {
      throw createImError(IM_ERRORS.qrAuthNotFound);
    }
    if (session.status === 'CONFIRMED' || session.status === 'FAILED') {
      return this.toPayload(qrId, session);
    }
    if (Date.parse(session.expiresAt) <= Date.now()) {
      session.status = 'EXPIRED';
      session.errorCode = IM_ERRORS.qrAuthExpired;
      session.qrContent = null;
      session.qrImageDataUrl = null;
      await this.store(qrId, session, 60);
      return this.toPayload(qrId, session);
    }
    if (!session.qrContent) {
      return this.toPayload(qrId, session);
    }
    const connection = await ImAppConnection.findOne({
      _id: session.appConnectionId,
      tenantId,
      deletedAt: null,
    }).lean();
    if (!connection || !connection.enabled) {
      session.status = 'FAILED';
      session.errorCode = IM_ERRORS.connectionNotEnabled;
      await this.store(qrId, session, 60);
      return this.toPayload(qrId, session);
    }
    const client = getImPlatformClient('WECHAT');
    const polled = await client.pollQrAuth?.(connection as never, session.qrContent);
    if (!polled) return this.toPayload(qrId, session);

    if (polled.status === 'PENDING') return this.toPayload(qrId, session);
    if (polled.status === 'SCANNED') {
      session.status = 'SCANNED';
      await this.store(qrId, session);
      return this.toPayload(qrId, session);
    }
    if (polled.status === 'EXPIRED') {
      session.status = 'EXPIRED';
      session.errorCode = IM_ERRORS.qrAuthExpired;
      session.qrContent = null;
      session.qrImageDataUrl = null;
      await this.store(qrId, session, 60);
      return this.toPayload(qrId, session);
    }
    if (polled.status === 'FAILED') {
      session.status = 'FAILED';
      session.errorCode = polled.errorCode ?? IM_ERRORS.connectivityTestFailed;
      await this.store(qrId, session, 60);
      return this.toPayload(qrId, session);
    }

    // CONFIRMED
    if (!polled.externalUserId || !polled.botToken) {
      session.status = 'FAILED';
      session.errorCode = IM_ERRORS.connectivityTestFailed;
      await this.store(qrId, session, 60);
      return this.toPayload(qrId, session);
    }
    // 单实例/Redis 锁：并发轮询只允许一个请求完成 CONFIRMED upsert/启动轮询
    const lockKey = `im:wechat:qr:lock:${qrId}`;
    const lockToken = crypto.randomBytes(8).toString('hex');
    let locked = false;
    try {
      const acquired = await this.redisFactory().set(lockKey, lockToken, 'EX', 30, 'NX');
      locked = acquired === 'OK';
    } catch {
      locked = false;
    }
    if (!locked) {
      const latest = await this.read(qrId);
      return this.toPayload(qrId, latest ?? session);
    }
    try {
      const credentialEncrypted = encrypt(
        JSON.stringify({
          bot_token: polled.botToken,
          ilink_bot_id: polled.ilinkBotId ?? null,
        }),
      );
      try {
        const binding = await imUserBindingService.upsertActiveBinding({
          userId: session.userId,
          tenantId: session.tenantId,
          appConnectionId: String(connection._id),
          platform: connection.platform as ImPlatform,
          externalUserId: polled.externalUserId,
          displayName: polled.displayName ?? null,
          bindMethod: 'QR',
          wechatCredentialEncrypted: credentialEncrypted,
          wechatCredentialUpdatedAt: new Date(),
          resetWechatCursor: false,
        });
        session.status = 'CONFIRMED';
        session.qrContent = null;
        session.qrImageDataUrl = null;
        await this.store(qrId, session, 60);
        try {
          const mod = await import('./im-bootstrap.js');
          await mod.startImWechatRuntime?.(binding.id);
        } catch {
          // best-effort; supervisor reconcile will pick it up
        }
        return this.toPayload(qrId, session);
      } catch (err) {
        session.status = 'FAILED';
        session.errorCode =
          (err as { message?: string }).message === IM_ERRORS.bindingConflict
            ? IM_ERRORS.bindingConflict
            : IM_ERRORS.connectivityTestFailed;
        await this.store(qrId, session, 60);
        if (session.errorCode === IM_ERRORS.bindingConflict) {
          throw createImError(IM_ERRORS.bindingConflict);
        }
        log.warn({ err, qrId }, 'wechat qr confirm failed');
        return this.toPayload(qrId, session);
      }
    } finally {
      try {
        await this.redisFactory().eval(
          `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`,
          1,
          lockKey,
          lockToken,
        );
      } catch {
        // best-effort lock release (TTL 30s)
      }
    }
  }
}

export const wechatQrAuthService = new WechatQrAuthService();
