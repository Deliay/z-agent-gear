import mongoose from 'mongoose';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import {
  BotImChannelBinding,
  type ImChannelRouteType,
} from '../../models/bot-im-channel-binding.js';
import { Bot } from '../../models/bot.js';
import { ImAppConnection, type ImPlatform } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { ImConversationMapping } from '../../models/im-conversation-mapping.js';
import { decrypt } from '../crypto.js';
import {
  assertWorkspaceWritable,
  getWorkspaceContext,
} from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { IM_ERRORS, createImError } from './im-errors.js';
import {
  decryptConnectionCredentials,
} from './im-app-connection-service.js';
import { getImPlatformClient } from './im-platform-registry.js';
import { wechatContextService } from './im-wechat-context.js';

const log = rootLogger.child({ component: 'im-binding' });

export interface CreateBotImChannelBindingInput {
  appConnectionId: string;
  routeType: ImChannelRouteType;
  channelId: string;
  channelName?: string | null;
  enabled?: boolean;
  redactSensitiveContent?: boolean;
}

export interface UpdateBotImChannelBindingInput {
  channelName?: string | null;
  enabled?: boolean | null;
  redactSensitiveContent?: boolean | null;
}

export interface BotImChannelBindingView {
  id: string;
  botId: string;
  workspaceId: string;
  appConnectionId: string;
  platform: ImPlatform;
  appName: string;
  routeType: ImChannelRouteType;
  channelId: string;
  channelName: string | null;
  enabled: boolean;
  redactSensitiveContent: boolean;
  lastMessageAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function validateChannelId(routeType: ImChannelRouteType, raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value || value.length > 256 || /\s/.test(value)) {
    throw createImError(IM_ERRORS.channelIdInvalid);
  }
  if (value === '*' && routeType !== 'DM') {
    throw createImError(IM_ERRORS.channelIdInvalid);
  }
  return value;
}

function decryptMemberWechatCredential(
  encrypted: { iv: string; ciphertext: string; tag: string } | null | undefined,
): Record<string, string> {
  if (!encrypted) return {};
  try {
    const parsed = JSON.parse(decrypt(encrypted)) as Record<string, unknown>;
    const result: Record<string, string> = {};
    if (typeof parsed.bot_token === 'string') result.botToken = parsed.bot_token;
    if (typeof parsed.botToken === 'string') result.botToken = parsed.botToken;
    return result;
  } catch {
    return {};
  }
}

export class ImChannelBindingService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  private requireWritable(): ReturnType<typeof getWorkspaceContext> {
    const context = getWorkspaceContext();
    assertWorkspaceWritable(context);
    return context;
  }

  private async findVisibleBinding(id: string): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const row = await BotImChannelBinding.findById(id).lean();
    return (row as unknown as Record<string, unknown>) ?? null;
  }

  async create(
    userId: string,
    tenantId: string,
    botId: string,
    input: CreateBotImChannelBindingInput,
  ): Promise<BotImChannelBindingView> {
    const context = this.requireWritable();
    if (!mongoose.isValidObjectId(botId)) throw createImError(IM_ERRORS.botNotFound);
    const bot = await Bot.findOne({ _id: botId, ...(context ? { workspaceId: context.id } : {}) }).lean();
    if (!bot) throw createImError(IM_ERRORS.botNotFound);
    if (!mongoose.isValidObjectId(input.appConnectionId)) {
      throw createImError(IM_ERRORS.connectionNotFound);
    }
    const connection = await ImAppConnection.findOne({
      _id: input.appConnectionId,
      tenantId,
      deletedAt: null,
    }).lean();
    if (!connection) throw createImError(IM_ERRORS.connectionNotFound);
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);

    const platform = connection.platform as ImPlatform;
    if (platform === 'WECHAT' && input.routeType !== 'DM') {
      throw createImError(IM_ERRORS.wechatDmOnly);
    }
    const channelId = validateChannelId(input.routeType, input.channelId);
    const redact = input.redactSensitiveContent ?? true;
    if ((input.routeType === 'GROUP' || input.routeType === 'CHANNEL') && redact === false) {
      throw createImError(IM_ERRORS.publicChannelRedactionRequired);
    }
    const channelName =
      input.channelName !== undefined && input.channelName !== null
        ? String(input.channelName).trim().slice(0, 256) || null
        : null;
    const workspaceId = context?.id ?? String(bot.workspaceId);
    try {
      const created = await BotImChannelBinding.create({
        userId,
        tenantId,
        workspaceId,
        botId: bot._id,
        appConnectionId: connection._id,
        platform,
        routeType: input.routeType,
        channelId,
        channelName,
        enabled: input.enabled ?? true,
        redactSensitiveContent: input.routeType === 'DM' ? redact : true,
        lastMessageAt: null,
      });
      return this.toView(created.toObject() as unknown as Record<string, unknown>, connection.name);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw createImError(IM_ERRORS.channelConflict);
      }
      throw err;
    }
  }

  async listByBot(
    userId: string,
    tenantId: string,
    botId: string,
  ): Promise<BotImChannelBindingView[]> {
    if (!mongoose.isValidObjectId(botId)) return [];
    const bot = await Bot.findOne({ _id: botId }).select('_id').lean();
    if (!bot) return [];
    const rows = await BotImChannelBinding.find({ botId, tenantId }).sort({ createdAt: 1, _id: 1 }).lean();
    const connectionIds = [...new Set(rows.map((row) => String(row.appConnectionId)))];
    const connections = await ImAppConnection.find({ _id: { $in: connectionIds } })
      .select('_id name')
      .lean();
    const nameById = new Map(connections.map((c) => [String(c._id), c.name]));
    return rows.map((row) =>
      this.toView(row as unknown as Record<string, unknown>, nameById.get(String(row.appConnectionId)) ?? ''),
    );
  }

  async update(
    userId: string,
    tenantId: string,
    id: string,
    input: UpdateBotImChannelBindingInput,
  ): Promise<BotImChannelBindingView> {
    this.requireWritable();
    const current = await this.findVisibleBinding(id);
    if (!current || String(current.tenantId) !== String(tenantId)) {
      throw createImError(IM_ERRORS.channelBindingNotFound);
    }
    const routeType = current.routeType as ImChannelRouteType;
    const set: Record<string, unknown> = {};
    if (input.channelName !== undefined) {
      set.channelName =
        input.channelName === null ? null : String(input.channelName).trim().slice(0, 256) || null;
    }
    if (input.enabled !== undefined && input.enabled !== null) set.enabled = input.enabled;
    if (input.redactSensitiveContent !== undefined && input.redactSensitiveContent !== null) {
      if ((routeType === 'GROUP' || routeType === 'CHANNEL') && input.redactSensitiveContent === false) {
        throw createImError(IM_ERRORS.publicChannelRedactionRequired);
      }
      if (routeType !== 'DM' && input.redactSensitiveContent === false) {
        throw createImError(IM_ERRORS.publicChannelRedactionRequired);
      }
      set.redactSensitiveContent =
        routeType === 'DM' ? input.redactSensitiveContent : true;
    }
    const updated = await BotImChannelBinding.findOneAndUpdate(
      { _id: id },
      { $set: set },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw createImError(IM_ERRORS.channelBindingNotFound);
    const connection = await ImAppConnection.findById(updated.appConnectionId).select('name').lean();
    return this.toView(updated as unknown as Record<string, unknown>, connection?.name ?? '');
  }

  async delete(userId: string, tenantId: string, id: string): Promise<boolean> {
    this.requireWritable();
    const current = await this.findVisibleBinding(id);
    if (!current || String(current.tenantId) !== String(tenantId)) {
      throw createImError(IM_ERRORS.channelBindingNotFound);
    }
    const result = await BotImChannelBinding.deleteOne({ _id: id });
    if (!result.deletedCount) throw createImError(IM_ERRORS.channelBindingNotFound);
    return true;
  }

  async test(
    userId: string,
    tenantId: string,
    id: string,
  ): Promise<{ success: boolean; errorCode: string | null; errorMessage: string | null; durationMs: number }> {
    this.requireWritable();
    const started = Date.now();
    const finish = (success: boolean, errorMessage: string | null) => ({
      success,
      errorCode: success ? null : IM_ERRORS.channelTestFailed,
      errorMessage,
      durationMs: Math.max(0, Date.now() - started),
    });
    const current = await this.findVisibleBinding(id);
    if (!current || String(current.tenantId) !== String(tenantId)) {
      throw createImError(IM_ERRORS.channelBindingNotFound);
    }
    const connection = await ImAppConnection.findOne({
      _id: current.appConnectionId,
      tenantId,
      deletedAt: null,
    }).lean();
    if (!connection) throw createImError(IM_ERRORS.connectionNotFound);
    if (!connection.enabled) throw createImError(IM_ERRORS.connectionNotEnabled);
    const platform = connection.platform as ImPlatform;
    const client = getImPlatformClient(platform);
    const context = getWorkspaceContext();

    if (platform === 'WECHAT') {
      const binding = await ImUserBinding.findOne({
        tenantId,
        appConnectionId: connection._id,
        platform: 'WECHAT',
        userId,
        status: 'ACTIVE',
      }).lean();
      if (!binding || !binding.wechatCredentialEncrypted) {
        return finish(false, platform === 'WECHAT' && current.channelId === '*'
          ? '默认私聊路由需当前用户已绑定该平台账号并产生有效会话上下文后再测试'
          : '平台账号未完成个人微信授权');
      }
      const contextToken = await wechatContextService.get(String(binding._id));
      if (!contextToken) {
        return finish(false, '默认私聊路由需当前用户已绑定该平台账号并产生有效会话上下文后再测试');
      }
      const targetChannel =
        current.channelId === '*' || !current.channelId
          ? binding.externalUserId
          : String(current.channelId);
      const result = await client.sendMessage(
        connection as never,
        decryptMemberWechatCredential(binding.wechatCredentialEncrypted as never),
        { externalUserId: targetChannel, text: 'ZAG 频道绑定测试消息', contextToken },
      );
      return finish(result.ok, result.ok ? null : '测试消息发送失败，请检查频道标识或个人微信会话上下文');
    }

    const credentials = decryptConnectionCredentials(connection as never);
    if (current.channelId === '*') {
      if (!context) return finish(false, '默认私聊路由需当前用户已绑定该平台账号并产生有效会话上下文后再测试');
      const binding = await ImUserBinding.findOne({
        tenantId,
        appConnectionId: connection._id,
        platform,
        userId,
        status: 'ACTIVE',
      }).lean();
      if (!binding) {
        return finish(false, '默认私聊路由需当前用户已绑定该平台账号并产生有效会话上下文后再测试');
      }
      const result = await client.sendMessage(connection as never, credentials, {
        externalUserId: binding.externalUserId,
        text: 'ZAG 默认私聊路由测试消息',
      });
      return finish(result.ok, result.ok ? null : '测试消息发送失败，请检查平台接入配置或绑定状态');
    }

    const result = await client.sendMessage(connection as never, credentials, {
      targetKind: current.routeType === 'CHANNEL' ? 'CHANNEL' : current.routeType === 'GROUP' ? 'GROUP' : 'USER',
      channelId: String(current.channelId),
      text: 'ZAG 频道绑定测试消息',
    });
    if (!result.ok) {
      log.warn(
        { connectionId: String(connection._id), platform, bindingId: id },
        'im channel test send failed',
      );
      return finish(false, '测试消息发送失败，请检查频道标识或平台接入配置');
    }
    return finish(true, null);
  }

  async deleteByBotCascade(botId: string): Promise<{ bindings: number; mappings: number }> {
    const bindings = await BotImChannelBinding.deleteMany({ botId });
    const mappings = await ImConversationMapping.updateMany(
      { botId, status: { $ne: 'CLOSED' } },
      { $set: { status: 'CLOSED' } },
    );
    return { bindings: bindings.deletedCount ?? 0, mappings: mappings.modifiedCount ?? 0 };
  }

  async touchLastMessage(bindingId: string, at: Date = new Date()): Promise<void> {
    try {
      await BotImChannelBinding.updateOne(
        { _id: bindingId },
        { $set: { lastMessageAt: at } },
      );
    } catch {
      // best-effort
    }
  }

  toView(row: Record<string, unknown>, appName: string): BotImChannelBindingView {
    return {
      id: String(row._id),
      botId: String(row.botId),
      workspaceId: String(row.workspaceId),
      appConnectionId: String(row.appConnectionId),
      platform: row.platform as ImPlatform,
      appName,
      routeType: row.routeType as ImChannelRouteType,
      channelId: String(row.channelId),
      channelName: (row.channelName as string | null) ?? null,
      enabled: Boolean(row.enabled),
      redactSensitiveContent: Boolean(row.redactSensitiveContent),
      lastMessageAt: iso(row.lastMessageAt),
      createdByUserId: String(row.userId),
      createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
      updatedAt: iso(row.updatedAt) ?? new Date(0).toISOString(),
    };
  }
}

export const imChannelBindingService = new ImChannelBindingService();
