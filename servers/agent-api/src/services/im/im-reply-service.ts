import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { config } from '../../config/index.js';
import { decrypt } from '../crypto.js';
import type { ImPlatform } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { decryptConnectionCredentials } from './im-app-connection-service.js';
import type { ImSendMessageInput } from './im-platform-client.js';
import { getImPlatformClient } from './im-platform-registry.js';
import { wechatContextService } from './im-wechat-context.js';
import type { ImActionResult } from './im-action-service.js';
import { getWorkspaceContext } from '../workspace-context.js';
import { runWithSessionStoreContext } from '../bot/session-store-context.js';
import { ImAppConnection } from '../../models/im-app-connection.js';

const log = rootLogger.child({ component: 'im-gateway' });

export interface ImReplyTarget {
  connection: Record<string, unknown>;
  binding?: Record<string, unknown> | null;
  platform?: ImPlatform;
  routeType?: 'DM' | 'GROUP' | 'CHANNEL' | string | null;
  targetKind?: 'USER' | 'GROUP' | 'CHANNEL';
  channelId?: string | null;
  externalUserId?: string | null;
  threadKey?: string | null;
  messageId?: string | null;
  redactSensitiveContent?: boolean;
}

function resolveTargetKind(target: ImReplyTarget): 'USER' | 'GROUP' | 'CHANNEL' {
  if (target.targetKind) return target.targetKind;
  if (target.routeType === 'CHANNEL') return 'CHANNEL';
  if (target.routeType === 'GROUP') return 'GROUP';
  if (target.routeType === 'DM') return 'USER';
  // 未知路由保守按用户私聊，但绝不把 externalUserId 当 channelId
  return 'USER';
}

function buildReplyInput(target: ImReplyTarget, text: string): ImSendMessageInput {
  const platform = (target.platform ?? target.connection.platform) as ImPlatform;
  const kind = resolveTargetKind(target);
  // QQ 私聊禁止把 externalUserId 当 channelId；其它平台保留真实频道/会话 ID（Slack D.. / 飞书 chat_id）
  const channelId =
    (kind !== 'USER' || platform !== 'QQ') && target.channelId && target.channelId !== '*'
      ? target.channelId
      : undefined;
  return {
    targetKind: kind,
    channelId,
    externalUserId: target.externalUserId,
    threadKey: target.threadKey,
    text,
  };
}

function decryptMemberCredential(encrypted: unknown): Record<string, string> {
  if (!encrypted || typeof encrypted !== 'object') return {};
  try {
    const parsed = JSON.parse(decrypt(encrypted as never)) as Record<string, unknown>;
    const result: Record<string, string> = {};
    if (typeof parsed.bot_token === 'string') result.botToken = parsed.bot_token;
    if (typeof parsed.botToken === 'string') result.botToken = parsed.botToken;
    return result;
  } catch {
    return {};
  }
}

export class ImReplyService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  private async resolveCredentials(target: ImReplyTarget): Promise<{
    credentials: Record<string, string>;
    contextToken?: string | null;
    platform: ImPlatform;
    connection: Record<string, unknown>;
  }> {
    const connection = target.connection;
    const platform = (target.platform ?? connection.platform) as ImPlatform;
    if (platform === 'WECHAT') {
      let binding = target.binding ?? null;
      if (!binding && target.externalUserId) {
        binding = (await ImUserBinding.findOne({
          tenantId: connection.tenantId,
          appConnectionId: connection._id,
          platform: 'WECHAT',
          status: 'ACTIVE',
          externalUserId: target.externalUserId,
        } as never).lean()) as unknown as Record<string, unknown> | null;
      }
      const credentials = decryptMemberCredential(binding?.wechatCredentialEncrypted);
      const contextToken = binding?._id
        ? await wechatContextService.get(String(binding._id))
        : null;
      return { credentials, contextToken, platform, connection };
    }
    return {
      credentials: decryptConnectionCredentials(connection as never),
      platform,
      connection,
    };
  }

  async sendText(target: ImReplyTarget, text: string): Promise<{ ok: boolean; messageId?: string | null }> {
    const { credentials, contextToken, platform, connection } = await this.resolveCredentials(target);
    const client = getImPlatformClient(platform);
    const input: ImSendMessageInput = {
      ...buildReplyInput(target, text),
      ...(contextToken ? { contextToken } : {}),
      ...(target.messageId && platform === 'QQ' ? { replyToMessageId: target.messageId } : {}),
    };
    const result = await client.sendMessage(connection as never, credentials, input);
    if (!result.ok) {
      log.warn({ platform, connectionId: String(connection._id ?? '') }, 'im reply send failed');
    }
    return { ok: result.ok, messageId: result.messageId ?? null };
  }

  async sendBindingGuide(target: ImReplyTarget): Promise<void> {
    const link = `${config.frontendUrl.replace(/\/+$/, '')}/settings?category=im&section=im`;
    const message =
      `尚未绑定 IM 账号。请前往设置中心 > IM 集成，生成一次性绑定码后在私聊中发送 /zag link <绑定码> 完成绑定。` +
      `\n${link}`;
    await this.sendText(target, message);
  }

  async sendUnboundGuide(target: ImReplyTarget): Promise<void> {
    await this.sendBindingGuide(target);
  }

  async sendHelp(target: ImReplyTarget): Promise<void> {
    const message = [
      '可用指令：',
      '/help — 查看帮助',
      '/new — 开启一个全新的 Bot 会话',
      '/zag link <绑定码> — 绑定或重新绑定当前 IM 账号',
      '审批快捷指令：/approve <短码>、/always <短码>、/deny <短码>、/accept <短码>、/decline <短码>、/pick <短码> <编号>、/reject <短码> <原因>',
    ].join('\n');
    await this.sendText(target, message);
  }

  async sendWorkspaceDenied(target: ImReplyTarget): Promise<void> {
    await this.sendText(
      target,
      '暂无权限访问该工作区或 Bot。请确认账号已加入对应工作区，或联系管理员授权。',
    );
  }

  async sendReadOnlyNotice(target: ImReplyTarget, deepLink?: string | null): Promise<void> {
    const suffix = deepLink ? `\n前往 Web 端查看：${deepLink}` : '';
    await this.sendText(target, `当前工作区为只读，无法执行该操作。${suffix}`);
  }

  async sendUnavailable(target: ImReplyTarget, deepLink?: string | null): Promise<void> {
    const suffix = deepLink ? `\n前往 Web 端查看：${deepLink}` : '';
    await this.sendText(target, `Bot 或工作流当前暂不可用，请稍后重试。${suffix}`);
  }

  async sendActionResult(target: ImReplyTarget, result: ImActionResult): Promise<void> {
    const suffix = result.deepLink ? `\n查看详情：${result.deepLink}` : '';
    await this.sendText(target, `${result.message}${suffix}`);
  }

  private sanitizeProgressOutbound(target: ImReplyTarget & { isFinal?: boolean }, text: string): string {
    if (target.redactSensitiveContent === false) return text;
    const allowed = text
      .split('\n')
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.includes('查看详情') ||
          /^(正在执行工具…?|工具执行完成…?|正在规划步骤…?|任务已结束|任务已完成|等待人工处理)$/.test(line),
      );
    if (allowed.length > 0) return allowed.join('\n');
    return target.isFinal ? '任务已结束' : '任务进度已更新';
  }

  async sendProgressSnapshot(
    target: ImReplyTarget & { mappingId?: string; botSessionId?: string; isFinal?: boolean },
    text: string,
  ): Promise<void> {
    const { credentials, contextToken, platform, connection } = await this.resolveCredentials(target);
    const client = getImPlatformClient(platform);
    const baseInput = buildReplyInput(target, '');
    const cacheKey = target.mappingId ? `im:progress:msg:${target.mappingId}` : null;
    let cachedMessageId: string | null = null;
    if (cacheKey) {
      try {
        cachedMessageId = await this.redisFactory().get(cacheKey);
      } catch {
        cachedMessageId = null;
      }
    }
    const outboundText = this.sanitizeProgressOutbound(target, text);
    const supportsEdit = platform === 'SLACK' || platform === 'FEISHU' || platform === 'WECOM';
    if (supportsEdit && cachedMessageId) {
      const edited = await client.editMessage(connection as never, credentials, cachedMessageId, {
        ...baseInput,
        text: outboundText,
        ...(contextToken ? { contextToken } : {}),
      });
      if (edited.ok) return;
    }
    const sent = await client.sendMessage(connection as never, credentials, {
      ...baseInput,
      text: outboundText,
      ...(contextToken ? { contextToken } : {}),
      ...(target.messageId && platform === 'QQ' ? { replyToMessageId: target.messageId } : {}),
    });
    if (sent.ok && cacheKey && sent.messageId && supportsEdit) {
      try {
        await this.redisFactory().set(cacheKey, sent.messageId, 'EX', 3_600);
      } catch {
        // ignore cache failure
      }
    }
  }

  async resolveTargetForMapping(mapping: Record<string, unknown>): Promise<ImReplyTarget | null> {
    const connection = await ImAppConnection.findById(mapping.appConnectionId).lean();
    if (!connection || connection.deletedAt || !connection.enabled) return null;
    const platform = mapping.platform as ImPlatform;
    const routeType = (mapping.routeType as string) ?? 'DM';
    let binding: Record<string, unknown> | null = null;
    if (platform === 'WECHAT' || (platform === 'QQ' && routeType === 'DM')) {
      binding = (await ImUserBinding.findOne({
        tenantId: mapping.tenantId,
        userId: mapping.userId,
        appConnectionId: mapping.appConnectionId,
        platform,
        status: 'ACTIVE',
      } as never).lean()) as unknown as Record<string, unknown> | null;
    }
    // QQ C2C DM 的 mapping.channelId 回退存的是用户 openid；必须恢复 externalUserId 走 /v2/users/{openid}/messages
    const externalUserId =
      (binding?.externalUserId as string | undefined) ??
      (platform === 'QQ' && routeType === 'DM' && mapping.channelId && mapping.channelId !== '*'
        ? String(mapping.channelId)
        : undefined);
    return {
      connection: connection as unknown as Record<string, unknown>,
      binding,
      platform,
      routeType,
      channelId: mapping.channelId as string,
      externalUserId,
      threadKey: (mapping.threadKey as string | null) ?? null,
      redactSensitiveContent: true,
    };
  }

  async touchMappingOutbound(mapping: Record<string, unknown>): Promise<void> {
    const workspaceId = mapping.workspaceId ? String(mapping.workspaceId) : '';
    if (!workspaceId) return;
    const context = getWorkspaceContext();
    if (context?.readOnly) {
      await runWithSessionStoreContext(workspaceId, async () => {
        const { ImConversationMapping } = await import('../../models/im-conversation-mapping.js');
        await ImConversationMapping.updateOne(
          { _id: mapping._id },
          { $set: { lastOutboundAt: new Date() } },
        );
      }).catch(() => undefined);
      return;
    }
    const mod = await import('../../models/im-conversation-mapping.js');
    await mod.ImConversationMapping.updateOne(
      { _id: mapping._id },
      { $set: { lastOutboundAt: new Date() } },
    ).catch(() => undefined);
  }
}

export const imReplyService = new ImReplyService();
