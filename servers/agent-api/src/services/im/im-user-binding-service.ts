import crypto from 'node:crypto';
import mongoose from 'mongoose';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { config } from '../../config/index.js';
import {
  ImUserBinding,
  type ImBindingMethod,
} from '../../models/im-user-binding.js';
import type { ImPlatform } from '../../models/im-app-connection.js';
import type { HydratedDocument } from 'mongoose';
import { ImAppConnection } from '../../models/im-app-connection.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { IM_ERRORS, createImError } from './im-errors.js';
import {
  assertPlatformCapability,
  buildOAuthCallbackUrl,
  getPlatformCapabilities,
} from './im-platform-config.js';
import { imAppConnectionService } from './im-app-connection-service.js';
import { getImPlatformClient } from './im-platform-registry.js';
import { wechatContextService } from './im-wechat-context.js';
import type { NormalizedImInboundEvent } from './im-event-normalizer.js';

const log = rootLogger.child({ component: 'im-binding' });

export const IM_BINDING_CODE_TTL_SECONDS = 300;
export const IM_OAUTH_STATE_TTL_SECONDS = 300;

export function bindingCodeKey(code: string): string {
  return `im:binding-code:${code}`;
}
export function oauthStateKey(state: string): string {
  return `im:oauth:state:${state}`;
}

function randomCode(length = 10): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

function randomState(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export interface ImUserBindingView {
  id: string;
  platform: ImPlatform;
  appConnectionId: string;
  appName: string;
  externalUserId: string;
  displayName: string | null;
  bindMethod: ImBindingMethod;
  status: 'ACTIVE' | 'REVOKED';
  credentialSet: boolean;
  boundAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface UpsertBindingInput {
  userId: string;
  tenantId: string;
  appConnectionId: string;
  platform: ImPlatform;
  externalUserId: string;
  displayName?: string | null;
  bindMethod: ImBindingMethod;
  wechatCredentialEncrypted?: { iv: string; ciphertext: string; tag: string } | null;
  wechatCredentialUpdatedAt?: Date | null;
  resetWechatCursor?: boolean;
}

export class ImUserBindingService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async generateLinkCode(userId: string, tenantId: string, appConnectionId: string) {
    const connection = await imAppConnectionService.requireConnection(tenantId, appConnectionId);
    const platform = connection.platform as ImPlatform;
    assertPlatformCapability(platform, 'supportsLinkCode');
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);
    const code = randomCode(10);
    const expiresAt = new Date(Date.now() + IM_BINDING_CODE_TTL_SECONDS * 1000);
    const payload = {
      userId,
      tenantId,
      appConnectionId: String(connection._id),
      platform,
      expiresAt: expiresAt.toISOString(),
    };
    await this.redisFactory().set(
      bindingCodeKey(code),
      JSON.stringify(payload),
      'EX',
      IM_BINDING_CODE_TTL_SECONDS,
    );
    const instruction = `在对应 IM 机器人私聊中发送 /zag link ${code}`;
    return {
      code,
      expiresAt: expiresAt.toISOString(),
      instruction,
      platform,
      appConnectionId: String(connection._id),
    };
  }

  async consumeLinkCode(
    event: Pick<NormalizedImInboundEvent, 'platform' | 'externalUserId' | 'displayName' | 'connectionId' | 'text'>,
    code: string,
  ): Promise<ImUserBindingView> {
    const normalizedCode = String(code ?? '').trim();
    if (!normalizedCode) throw createImError(IM_ERRORS.linkCodeInvalid);
    let raw: string | null = null;
    try {
      raw = await this.redisFactory().getdel(bindingCodeKey(normalizedCode));
    } catch (err) {
      log.warn({ err }, 'im link code consume failed');
      throw createImError(IM_ERRORS.linkCodeInvalid);
    }
    if (!raw) throw createImError(IM_ERRORS.linkCodeInvalid);
    let payload: {
      userId: string;
      tenantId: string;
      appConnectionId: string;
      platform: ImPlatform;
      expiresAt: string;
    };
    try {
      payload = JSON.parse(raw);
    } catch {
      throw createImError(IM_ERRORS.linkCodeInvalid);
    }
    if (!payload?.appConnectionId || payload.appConnectionId !== event.connectionId) {
      throw createImError(IM_ERRORS.linkCodeInvalid);
    }
    if (payload.platform !== event.platform) throw createImError(IM_ERRORS.linkCodeInvalid);
    if (!payload.expiresAt || Date.parse(payload.expiresAt) <= Date.now()) {
      throw createImError(IM_ERRORS.linkCodeInvalid);
    }
    if (!event.externalUserId) throw createImError(IM_ERRORS.linkCodeInvalid);

    const connection = await ImAppConnection.findOne({
      _id: payload.appConnectionId,
      tenantId: payload.tenantId,
      deletedAt: null,
    }).lean();
    if (!connection || !connection.enabled) {
      throw createImError(IM_ERRORS.linkCodeInvalid);
    }
    return this.upsertActiveBinding({
      userId: payload.userId,
      tenantId: payload.tenantId,
      appConnectionId: payload.appConnectionId,
      platform: payload.platform,
      externalUserId: event.externalUserId,
      displayName: event.displayName ?? null,
      bindMethod: 'LINK_CODE',
    });
  }

  async startOAuthBinding(userId: string, tenantId: string, appConnectionId: string) {
    const connection = await imAppConnectionService.requireConnection(tenantId, appConnectionId);
    const platform = connection.platform as ImPlatform;
    assertPlatformCapability(platform, 'supportsOAuth');
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);
    const state = randomState();
    const nonce = crypto.randomBytes(8).toString('hex');
    await this.redisFactory().set(
      oauthStateKey(state),
      JSON.stringify({ userId, tenantId, appConnectionId: String(connection._id), nonce }),
      'EX',
      IM_OAUTH_STATE_TTL_SECONDS,
    );
    const redirectUri = buildOAuthCallbackUrl(String(connection._id));
    const client = getImPlatformClient(platform);
    const base = client.baseUrl();
    let authorizeUrl: URL;
    if (platform === 'SLACK') {
      // Slack 官方 OAuth v2 授权地址（根域，非 API 基址）
      const root = base.replace(/\/api$/, '');
      authorizeUrl = new URL(`${root}/oauth/v2/authorize`);
      authorizeUrl.searchParams.set('client_id', String(connection.publicConfig?.clientId ?? ''));
      authorizeUrl.searchParams.set('scope', 'chat:write,users:read');
    } else if (platform === 'FEISHU') {
      // 飞书官方网页授权地址
      authorizeUrl = new URL(`${base}/authen/v1/authorize`);
      authorizeUrl.searchParams.set('app_id', String(connection.publicConfig?.appId ?? ''));
    } else {
      authorizeUrl = new URL(`${base}/oauth/authorize`);
    }
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('response_type', 'code');
    const expiresAt = new Date(Date.now() + IM_OAUTH_STATE_TTL_SECONDS * 1000).toISOString();
    return { authorizeUrl: authorizeUrl.toString(), expiresAt };
  }

  async consumeOAuthState(
    state: string,
    connectionId: string,
  ): Promise<{ userId: string; tenantId: string; appConnectionId: string; nonce: string }> {
    if (!state) throw createImError(IM_ERRORS.oauthNotSupported);
    let raw: string | null = null;
    try {
      raw = await this.redisFactory().getdel(oauthStateKey(state));
    } catch (err) {
      log.warn({ err }, 'im oauth state consume failed');
      throw createImError(IM_ERRORS.oauthNotSupported);
    }
    if (!raw) throw createImError(IM_ERRORS.oauthNotSupported);
    let payload: { userId: string; tenantId: string; appConnectionId: string; nonce: string };
    try {
      payload = JSON.parse(raw);
    } catch {
      throw createImError(IM_ERRORS.oauthNotSupported);
    }
    if (String(payload.appConnectionId) !== String(connectionId)) {
      throw createImError(IM_ERRORS.platformMismatch);
    }
    return payload;
  }

  async bindViaOAuth(input: {
    userId: string;
    tenantId: string;
    appConnectionId: string;
    platform: ImPlatform;
    externalUserId: string;
    displayName?: string | null;
  }): Promise<ImUserBindingView> {
    return this.upsertActiveBinding({
      userId: input.userId,
      tenantId: input.tenantId,
      appConnectionId: input.appConnectionId,
      platform: input.platform,
      externalUserId: input.externalUserId,
      displayName: input.displayName ?? null,
      bindMethod: 'OAUTH',
    });
  }

  async upsertActiveBinding(input: UpsertBindingInput): Promise<ImUserBindingView> {
    const filter = {
      tenantId: input.tenantId,
      appConnectionId: input.appConnectionId,
      platform: input.platform,
      externalUserId: input.externalUserId,
    };
    const existing = await ImUserBinding.findOne(filter);
    if (existing && existing.status === 'ACTIVE' && String(existing.userId) !== String(input.userId)) {
      throw createImError(IM_ERRORS.bindingConflict);
    }
    const now = new Date();
    const updateSet: Record<string, unknown> = {
      userId: input.userId,
      tenantId: input.tenantId,
      status: 'ACTIVE',
      bindMethod: input.bindMethod,
      boundAt: now,
      revokedAt: null,
      displayName: input.displayName ?? existing?.displayName ?? null,
    };
    if (input.wechatCredentialEncrypted !== undefined) {
      updateSet.wechatCredentialEncrypted = input.wechatCredentialEncrypted;
    }
    if (input.wechatCredentialUpdatedAt !== undefined) {
      updateSet.wechatCredentialUpdatedAt = input.wechatCredentialUpdatedAt;
    }
    if (input.resetWechatCursor) {
      updateSet.wechatCursor = input.resetWechatCursor ? null : (existing?.wechatCursor ?? null);
    }
    try {
      const updated = await ImUserBinding.findOneAndUpdate(
        filter,
        {
          $set: updateSet,
          $setOnInsert: {
            appConnectionId: input.appConnectionId,
            platform: input.platform,
            externalUserId: input.externalUserId,
          },
        },
        { upsert: true, returnDocument: 'after' },
      ).lean();
      return this.toView(updated as unknown as Record<string, unknown>);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        const raced = await ImUserBinding.findOne(filter).lean();
        if (!raced) throw createImError(IM_ERRORS.bindingConflict);
        if (raced.status === 'ACTIVE' && String(raced.userId) !== String(input.userId)) {
          throw createImError(IM_ERRORS.bindingConflict);
        }
        // 同用户并发刷新 / REVOKED 复用：按唯一键命中文档做非 upsert 更新，不误报冲突
        const updated = await ImUserBinding.findOneAndUpdate(
          { _id: raced._id },
          { $set: updateSet },
          { returnDocument: 'after' },
        ).lean();
        if (!updated) throw createImError(IM_ERRORS.bindingConflict);
        return this.toView(updated as unknown as Record<string, unknown>);
      }
      throw err;
    }
  }

  async listForUser(
    userId: string,
    tenantId: string,
    platform?: ImPlatform | null,
  ): Promise<ImUserBindingView[]> {
    const filter: Record<string, unknown> = { userId, tenantId };
    if (platform) filter.platform = platform;
    const rows = await ImUserBinding.find(filter).sort({ boundAt: -1, _id: -1 }).lean();
    const connectionIds = [...new Set(rows.map((row) => String(row.appConnectionId)))];
    const connections = await ImAppConnection.find({ _id: { $in: connectionIds } })
      .select('_id name')
      .lean();
    const nameById = new Map(connections.map((c) => [String(c._id), c.name]));
    return rows.map((row) => this.toView(row as unknown as Record<string, unknown>, nameById));
  }

  async revoke(userId: string, tenantId: string, id: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(id)) throw createImError(IM_ERRORS.bindingNotFound);
    const binding = await ImUserBinding.findOne({ _id: id, userId, tenantId });
    if (!binding) throw createImError(IM_ERRORS.bindingNotFound);
    const now = new Date();
    const update: Record<string, unknown> = {
      status: 'REVOKED',
      revokedAt: now,
    };
    if (binding.platform === 'WECHAT') {
      update.wechatCredentialEncrypted = null;
      update.wechatCredentialUpdatedAt = null;
      update.wechatCursor = null;
    }
    const updated = await ImUserBinding.findOneAndUpdate(
      { _id: id, userId, tenantId },
      { $set: update },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw createImError(IM_ERRORS.bindingNotFound);
    if (binding.platform === 'WECHAT') {
      await wechatContextService.delete(String(binding._id));
      try {
        const mod = await import('./im-bootstrap.js');
        await mod.stopImWechatRuntime?.(String(binding._id));
      } catch {
        // best-effort（无本地 runtime 时租约 TTL 自然过期，禁止无条件 DEL 他人租约）
      }
    }
    return true;
  }

  async resolveActiveByExternal(
    tenantId: string,
    appConnectionId: string,
    platform: ImPlatform,
    externalUserId: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await ImUserBinding.findOne({
      tenantId,
      appConnectionId,
      platform,
      externalUserId,
      status: 'ACTIVE',
    }).lean();
    return (row as unknown as Record<string, unknown>) ?? null;
  }

  async markUsed(bindingId: string): Promise<void> {
    await ImUserBinding.updateOne({ _id: bindingId }, { $set: { lastUsedAt: new Date() } }).catch(
      () => undefined,
    );
  }

  async findBinding(bindingId: string): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(bindingId)) return null;
    const row = await ImUserBinding.findById(bindingId).lean();
    return (row as unknown as Record<string, unknown>) ?? null;
  }

  toView(
    row: Record<string, unknown>,
    appNameById?: Map<string, string>,
  ): ImUserBindingView {
    return {
      id: String(row._id),
      platform: row.platform as ImPlatform,
      appConnectionId: String(row.appConnectionId),
      appName: appNameById?.get(String(row.appConnectionId)) ?? '',
      externalUserId: String(row.externalUserId ?? ''),
      displayName: (row.displayName as string | null) ?? null,
      bindMethod: row.bindMethod as ImBindingMethod,
      status: (row.status as 'ACTIVE' | 'REVOKED') ?? 'ACTIVE',
      credentialSet: Boolean(row.wechatCredentialEncrypted),
      boundAt: iso(row.boundAt) ?? new Date(0).toISOString(),
      lastUsedAt: iso(row.lastUsedAt),
      revokedAt: iso(row.revokedAt),
    };
  }
}

export async function hydrateBindingViews(
  service: ImUserBindingService,
  rows: Array<Record<string, unknown>>,
): Promise<ImUserBindingView[]> {
  const connectionIds = [...new Set(rows.map((row) => String(row.appConnectionId)))];
  const connections = await ImAppConnection.find({ _id: { $in: connectionIds } })
    .select('_id name')
    .lean();
  const nameById = new Map(connections.map((c) => [String(c._id), c.name]));
  return rows.map((row) => service.toView(row, nameById));
}

export const imUserBindingService = new ImUserBindingService();
export { config };
