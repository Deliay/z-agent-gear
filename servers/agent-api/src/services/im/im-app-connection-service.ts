import crypto from 'node:crypto';
import mongoose, { type HydratedDocument } from 'mongoose';
import { config } from '../../config/index.js';
import {
  ImAppConnection,
  type IImAppConnection,
  type ImConnectionMode,
  type ImPlatform,
} from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { decrypt, encrypt } from '../crypto.js';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  IM_ERRORS,
  createImError,
  toImGraphQLError,
} from './im-errors.js';
import {
  assertPlatformMode,
  assertRequiredCredentials,
  buildCallbackEndpoints,
  getPlatformCapabilities,
  isOAuthConfigured,
  validateCredentialKeys,
  validatePublicConfig,
} from './im-platform-config.js';
import { getImPlatformClient } from './im-platform-registry.js';
import { imHealthService, type ImHealthState } from './im-health-service.js';
import { assertTenantAdminForIm } from './im-workspace-context.js';
import { wechatContextService } from './im-wechat-context.js';

const log = rootLogger.child({ component: 'im-binding' });

export interface CreateImAppConnectionInput {
  platform: ImPlatform;
  name: string;
  mode: ImConnectionMode;
  enabled?: boolean;
  publicConfig?: unknown;
  credentials: Array<{ key: string; secret: string }>;
}

export interface UpdateImAppConnectionInput {
  name?: string | null;
  mode?: ImConnectionMode | null;
  enabled?: boolean | null;
  publicConfig?: unknown;
  credentials?: Array<{ key: string; secret: string }> | null;
}

export interface ImConnectionView {
  id: string;
  platform: ImPlatform;
  name: string;
  mode: ImConnectionMode;
  enabled: boolean;
  publicConfig: Record<string, unknown>;
  configuredCredentials: string[];
  callbackEndpoints: Array<{ purpose: string; url: string }>;
  status: ImHealthState['status'];
  lastEventAt: string | null;
  lastErrorCode: string | null;
  healthUpdatedAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function decryptConnectionCredentials(connection: {
  platform?: ImPlatform;
  credentialsEncrypted?: { iv: string; ciphertext: string; tag: string } | null;
}): Record<string, string> {
  if (!connection.credentialsEncrypted || connection.platform === 'WECHAT') return {};
  try {
    const parsed = JSON.parse(decrypt(connection.credentialsEncrypted));
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') result[key] = value;
    }
    return result;
  } catch (err) {
    log.warn({ err, connectionPlatform: connection.platform }, 'im credentials decrypt failed');
    return {};
  }
}


/** 严格解密（回调验签/业务关键路径）：缺失/损坏/解密失败直接抛错，禁止 fail-open。 */
export function decryptConnectionCredentialsStrict(connection: {
  platform?: ImPlatform;
  credentialsEncrypted?: { iv: string; ciphertext: string; tag: string } | null;
}): Record<string, string> {
  if (connection.platform === 'WECHAT') return {};
  const encrypted = connection.credentialsEncrypted;
  if (!encrypted || !encrypted.iv || !encrypted.ciphertext || !encrypted.tag) {
    throw new Error('IM_CREDENTIALS_UNAVAILABLE');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decrypt(encrypted));
  } catch {
    throw new Error('IM_CREDENTIALS_UNAVAILABLE');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('IM_CREDENTIALS_UNAVAILABLE');
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

export function credentialsMap(
  credentials: Array<{ key: string; secret: string }> | null | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const entry of credentials ?? []) {
    map[String(entry.key)] = String(entry.secret);
  }
  return map;
}

function normalizeName(name: unknown): string {
  const trimmed = String(name ?? '').trim();
  if (!trimmed || trimmed.length > 64) {
    throw createImError(IM_ERRORS.invalidConfiguration);
  }
  return trimmed;
}

function validatePlatformCredentialsInput(
  platform: ImPlatform,
  mode: ImConnectionMode,
  credentials: Array<{ key: string; secret: string }>,
): Record<string, string> {
  if (platform === 'WECHAT') {
    if (credentials.length > 0) throw createImError(IM_ERRORS.invalidConfiguration);
    return {};
  }
  validateCredentialKeys(platform, credentials);
  const map = credentialsMap(credentials);
  assertRequiredCredentials(platform, mode, map);
  return map;
}

export class ImAppConnectionService {
  constructor(
    private readonly redisFactory = () => getRedisClient(),
  ) {}

  async list(userId: string, tenantId: string): Promise<ImConnectionView[]> {
    await assertTenantAdminForIm(userId, tenantId);
    const rows = await ImAppConnection.find({ tenantId, deletedAt: null })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    return Promise.all(rows.map((row) => this.toView(row as unknown as Record<string, unknown>)));
  }

  async get(userId: string, tenantId: string, id: string): Promise<ImConnectionView | null> {
    await assertTenantAdminForIm(userId, tenantId);
    if (!mongoose.isValidObjectId(id)) return null;
    const row = await ImAppConnection.findOne({ _id: id, tenantId, deletedAt: null }).lean();
    if (!row) return null;
    return this.toView(row as unknown as Record<string, unknown>);
  }

  async create(
    userId: string,
    tenantId: string,
    input: CreateImAppConnectionInput,
  ): Promise<ImConnectionView> {
    await assertTenantAdminForIm(userId, tenantId);
    const platform = input.platform;
    const mode = input.mode;
    assertPlatformMode(platform, mode);
    const name = normalizeName(input.name);
    const publicConfig = validatePublicConfig(platform, input.publicConfig);
    const credentials = input.credentials ?? [];
    const map = validatePlatformCredentialsInput(platform, mode, credentials);

    const existing = await ImAppConnection.findOne({
      tenantId,
      platform,
      name,
      deletedAt: null,
    }).lean();
    if (existing) throw createImError(IM_ERRORS.invalidConfiguration);

    const credentialsEncrypted =
      platform === 'WECHAT' || Object.keys(map).length === 0
        ? null
        : encrypt(JSON.stringify(map));

    try {
      const created = await ImAppConnection.create({
        userId,
        tenantId,
        platform,
        name,
        mode,
        enabled: input.enabled ?? true,
        publicConfig,
        credentialsEncrypted,
        credentialKeys: platform === 'WECHAT' ? [] : Object.keys(map),
        credentialsUpdatedAt: credentialsEncrypted ? new Date() : null,
        deletedAt: null,
      });
      return this.toView(created.toObject() as unknown as Record<string, unknown>);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw createImError(IM_ERRORS.invalidConfiguration);
      }
      throw err;
    }
  }

  async update(
    userId: string,
    tenantId: string,
    id: string,
    input: UpdateImAppConnectionInput,
  ): Promise<ImConnectionView> {
    await assertTenantAdminForIm(userId, tenantId);
    if (!mongoose.isValidObjectId(id)) throw createImError(IM_ERRORS.connectionNotFound);
    const current = await ImAppConnection.findOne({ _id: id, tenantId, deletedAt: null });
    if (!current) throw createImError(IM_ERRORS.connectionNotFound);

    const platform = current.platform as ImPlatform;
    const nextMode = (input.mode ?? current.mode) as ImConnectionMode;
    if (input.mode !== undefined && input.mode !== null) assertPlatformMode(platform, nextMode);
    const nextName = input.name !== undefined && input.name !== null ? normalizeName(input.name) : current.name;
    const nextPublicConfig =
      input.publicConfig !== undefined
        ? validatePublicConfig(platform, input.publicConfig)
        : (current.publicConfig ?? {}) as Record<string, unknown>;

    const existingMap = decryptConnectionCredentials({
      platform,
      credentialsEncrypted: current.credentialsEncrypted as never,
    });
    let nextMap = existingMap;
    if (input.credentials !== undefined && input.credentials !== null) {
      if (platform === 'WECHAT') {
        if (input.credentials.length > 0) throw createImError(IM_ERRORS.invalidConfiguration);
      } else {
        validateCredentialKeys(platform, input.credentials);
        const incoming = credentialsMap(input.credentials);
        nextMap = { ...existingMap, ...incoming };
      }
    }
    if (platform !== 'WECHAT') {
      assertRequiredCredentials(platform, nextMode, nextMap);
    }

    const updateSet: Record<string, unknown> = {
      name: nextName,
      mode: nextMode,
      publicConfig: nextPublicConfig,
    };
    if (input.enabled !== undefined && input.enabled !== null) updateSet.enabled = input.enabled;
    if (platform !== 'WECHAT') {
      const changedCredentials =
        input.credentials !== undefined && input.credentials !== null && input.credentials.length > 0;
      if (changedCredentials || !current.credentialsEncrypted) {
        updateSet.credentialsEncrypted = encrypt(JSON.stringify(nextMap));
        updateSet.credentialsUpdatedAt = new Date();
      }
      updateSet.credentialKeys = Object.keys(nextMap);
    } else {
      updateSet.credentialsEncrypted = null;
      updateSet.credentialKeys = [];
    }

    try {
      const updated = await ImAppConnection.findOneAndUpdate(
        { _id: id, tenantId, deletedAt: null },
        { $set: updateSet },
        { returnDocument: 'after' },
      ).lean();
      if (!updated) throw createImError(IM_ERRORS.connectionNotFound);
      await this.notifyGatewayChange(id, {
        platform,
        enabled: Boolean(updated.enabled) && !updated.deletedAt,
        deleted: Boolean(updated.deletedAt),
      });
      return this.toView(updated as unknown as Record<string, unknown>);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw createImError(IM_ERRORS.invalidConfiguration);
      }
      throw err;
    }
  }

  async delete(userId: string, tenantId: string, id: string): Promise<boolean> {
    await assertTenantAdminForIm(userId, tenantId);
    if (!mongoose.isValidObjectId(id)) throw createImError(IM_ERRORS.connectionNotFound);
    const existing = await ImAppConnection.findOne({ _id: id, tenantId, deletedAt: null })
      .select('platform')
      .lean();
    if (!existing) throw createImError(IM_ERRORS.connectionNotFound);
    const result = await ImAppConnection.updateOne(
      { _id: id, tenantId, deletedAt: null },
      { $set: { deletedAt: new Date(), enabled: false } },
    );
    if (!result.modifiedCount) throw createImError(IM_ERRORS.connectionNotFound);
    await this.notifyGatewayChange(id, {
      platform: existing.platform as ImPlatform,
      enabled: false,
      deleted: true,
    });
    return true;
  }

  /** 凭据轮换/模式切换/启停/软删后立即停止旧运行时并按需重启（不等待 reconcile 周期） */
  private async notifyGatewayChange(
    connectionId: string,
    state: { platform: ImPlatform; enabled: boolean; deleted: boolean },
  ): Promise<void> {
    try {
      const mod = await import('./im-bootstrap.js');
      if (state.platform === 'WECHAT') {
        if (!state.enabled || state.deleted) {
          await mod.stopImWechatQrPollers?.(connectionId);
          await mod.stopImWechatConnectionRuntime?.(connectionId);
        } else {
          await mod.reconcileImRuntime?.();
        }
        return;
      }
      await mod.stopImConnectionRuntime?.(connectionId);
      if (state.enabled && !state.deleted) {
        await mod.reconcileImRuntime?.();
      }
    } catch {
      // best-effort
    }
  }

  async listBindableApps(userId: string, tenantId: string): Promise<
    Array<{
      appConnectionId: string;
      platform: ImPlatform;
      name: string;
      mode: ImConnectionMode;
      bindMethods: Array<'LINK_CODE' | 'OAUTH' | 'QR'>;
    }>
  > {
    const rows = await ImAppConnection.find({ tenantId, enabled: true, deletedAt: null })
      .sort({ createdAt: 1 })
      .lean();
    return rows.map((row) => {
      const platform = row.platform as ImPlatform;
      const capabilities = getPlatformCapabilities(platform);
      const bindMethods: Array<'LINK_CODE' | 'OAUTH' | 'QR'> = [];
      if (capabilities.supportsLinkCode) bindMethods.push('LINK_CODE');
      if (
        capabilities.supportsOAuth &&
        isOAuthConfigured(
          platform,
          (row.publicConfig ?? {}) as Record<string, unknown>,
          Array.isArray(row.credentialKeys) ? row.credentialKeys : [],
        )
      ) {
        bindMethods.push('OAUTH');
      }
      if (capabilities.supportsQrAuth) bindMethods.push('QR');
      return {
        appConnectionId: String(row._id),
        platform,
        name: row.name,
        mode: row.mode as ImConnectionMode,
        bindMethods,
      };
    });
  }

  async requireConnection(tenantId: string, connectionId: string): Promise<HydratedDocument<IImAppConnection>> {
    if (!mongoose.isValidObjectId(connectionId)) {
      throw createImError(IM_ERRORS.connectionNotFound);
    }
    const connection = await ImAppConnection.findOne({
      _id: connectionId,
      tenantId,
      deletedAt: null,
    });
    if (!connection) throw createImError(IM_ERRORS.connectionNotFound);
    return connection;
  }

  async testConnection(
    userId: string,
    tenantId: string,
    id: string,
    testUserBindingId?: string | null,
  ): Promise<{ success: boolean; errorCode: string | null; errorMessage: string | null; durationMs: number }> {
    await assertTenantAdminForIm(userId, tenantId);
    const started = Date.now();
    const finish = (success: boolean, errorCode: string | null, errorMessage: string | null) => ({
      success,
      errorCode,
      errorMessage,
      durationMs: Math.max(0, Date.now() - started),
    });
    if (!mongoose.isValidObjectId(id)) throw createImError(IM_ERRORS.connectionNotFound);
    const connection = await ImAppConnection.findOne({ _id: id, tenantId, deletedAt: null });
    if (!connection) throw createImError(IM_ERRORS.connectionNotFound);
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);

    const platform = connection.platform as ImPlatform;

    if (platform === 'WECHAT') {
      if (!testUserBindingId) {
        return finish(
          true,
          null,
          '通道配置有效；请成员扫码绑定个人微信，并在 IM 私聊产生有效会话上下文后再传入该绑定执行测试消息',
        );
      }
      if (!mongoose.isValidObjectId(testUserBindingId)) {
        return finish(
          false,
          IM_ERRORS.connectivityTestFailed,
          '测试绑定未完成授权或暂无有效个人微信会话上下文，请成员先扫码绑定并发送一条消息',
        );
      }
      const binding = await ImUserBinding.findOne({
        _id: testUserBindingId,
        tenantId,
        appConnectionId: connection._id,
        platform: 'WECHAT',
        status: 'ACTIVE',
      }).lean();
      if (!binding || !binding.wechatCredentialEncrypted) {
        return finish(
          false,
          IM_ERRORS.connectivityTestFailed,
          '测试绑定未完成授权或暂无有效个人微信会话上下文，请成员先扫码绑定并发送一条消息',
        );
      }
      const contextToken = await wechatContextService.get(String(binding._id));
      if (!contextToken) {
        return finish(
          false,
          IM_ERRORS.connectivityTestFailed,
          '测试绑定未完成授权或暂无有效个人微信会话上下文，请成员先扫码绑定并发送一条消息',
        );
      }
      let bindingCredentials: Record<string, string> = {};
      try {
        const decrypted = scope(decrypt(binding.wechatCredentialEncrypted));
        bindingCredentials = decrypted;
      } catch {
        return finish(
          false,
          IM_ERRORS.connectivityTestFailed,
          '测试绑定未完成授权或暂无有效个人微信会话上下文，请成员先扫码绑定并发送一条消息',
        );
      }
      const client = getImPlatformClient(platform);
      const result = await client.sendMessage(
        connection.toObject() as never,
        bindingCredentials,
        {
          externalUserId: binding.externalUserId,
          text: 'ZAG IM 连通性测试消息',
          contextToken,
        },
      );
      if (result.ok) return finish(true, null, null);
      return finish(false, IM_ERRORS.connectivityTestFailed, '连通性测试失败，请检查平台接入配置或个人微信会话上下文');
    }

    const credentials = decryptConnectionCredentials({
      platform,
      credentialsEncrypted: connection.credentialsEncrypted as never,
    });
    const client = getImPlatformClient(platform);
    try {
      const test = await client.testConnectivity(connection.toObject() as never, credentials);
      if (!test.ok) {
        return finish(false, IM_ERRORS.connectivityTestFailed, '连通性测试失败，请检查平台接入配置或凭据');
      }
      if (testUserBindingId) {
        if (!mongoose.isValidObjectId(testUserBindingId)) {
          return finish(false, IM_ERRORS.connectivityTestFailed, '测试绑定不存在或未授权');
        }
        const binding = await ImUserBinding.findOne({
          _id: testUserBindingId,
          tenantId,
          appConnectionId: connection._id,
          platform,
          status: 'ACTIVE',
        }).lean();
        if (!binding) {
          return finish(false, IM_ERRORS.connectivityTestFailed, '测试绑定不存在或未授权');
        }
        const sendResult = await client.sendMessage(connection.toObject() as never, credentials, {
          externalUserId: binding.externalUserId,
          text: 'ZAG IM 连通性测试消息',
        });
        if (!sendResult.ok) {
          return finish(false, IM_ERRORS.connectivityTestFailed, '连通性测试失败，发送测试消息未成功');
        }
      }
      return finish(true, null, null);
    } catch (err) {
      log.warn({ err, connectionId: id, platform }, 'im connectivity test failed');
      return finish(false, IM_ERRORS.connectivityTestFailed, '连通性测试失败，请检查平台接入配置或凭据');
    }
  }

  toView(row: Record<string, unknown>, health?: ImHealthState): Promise<ImConnectionView> {
    const healthPromise =
      health ??
      imHealthService.get({
        _id: row._id,
        enabled: row.enabled as boolean,
        deletedAt: row.deletedAt,
        platform: row.platform as string,
      });
    const base: Omit<ImConnectionView, 'status' | 'lastEventAt' | 'lastErrorCode' | 'healthUpdatedAt'> = {
      id: String(row._id),
      platform: row.platform as ImPlatform,
      name: String(row.name),
      mode: row.mode as ImConnectionMode,
      enabled: Boolean(row.enabled),
      publicConfig: (row.publicConfig ?? {}) as Record<string, unknown>,
      configuredCredentials: Array.isArray(row.credentialKeys)
        ? (row.credentialKeys as string[]).map(String)
        : [],
      callbackEndpoints: buildCallbackEndpoints({
        _id: row._id,
        platform: row.platform as ImPlatform,
        mode: row.mode as ImConnectionMode,
      }),
      createdByUserId: String(row.userId),
      createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
      updatedAt: iso(row.updatedAt) ?? new Date(0).toISOString(),
    };
    return Promise.resolve(healthPromise).then((h) => ({
      ...base,
      status: h.status,
      lastEventAt: h.lastEventAt,
      lastErrorCode: h.lastErrorCode,
      healthUpdatedAt: h.updatedAt,
    }));
  }

  safeError(err: unknown): GraphQLErrorLike {
    return toImGraphQLError(err);
  }
}

interface GraphQLErrorLike {
  message: string;
}

function scope(decryptedJson: string): Record<string, string> {
  const parsed = JSON.parse(decryptedJson) as Record<string, unknown>;
  const result: Record<string, string> = {};
  if (parsed.bot_token && typeof parsed.bot_token === 'string') result.botToken = parsed.bot_token;
  if (parsed.botToken && typeof parsed.botToken === 'string') result.botToken = parsed.botToken;
  if (parsed.ilink_bot_id && typeof parsed.ilink_bot_id === 'string') result.ilinkBotId = parsed.ilink_bot_id;
  if (parsed.ilink_user_id && typeof parsed.ilink_user_id === 'string') result.ilinkUserId = parsed.ilink_user_id;
  return result;
}

export const imAppConnectionService = new ImAppConnectionService();
export { config };
