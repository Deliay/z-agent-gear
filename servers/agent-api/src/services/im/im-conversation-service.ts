import crypto from 'node:crypto';
import type { Redis } from 'ioredis';
import mongoose from 'mongoose';
import { getRedisClient } from '../../middleware/redis.js';
import { config } from '../../config/index.js';
import { Session } from '../../models/session.js';
import { Bot } from '../../models/bot.js';
import { ImConversationMapping } from '../../models/im-conversation-mapping.js';
import { BotImChannelBinding } from '../../models/bot-im-channel-binding.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { sessionMessageService } from '../session-message-service.js';
import { projectBotRuntime } from '../bot/project-bot-runtime.js';
import { runWithSessionStoreContext } from '../bot/session-store-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { IM_ERRORS, IM_INTERNAL_REASONS, createImError } from './im-errors.js';
import { imReplyService, type ImReplyTarget } from './im-reply-service.js';
import { imUserBindingService } from './im-user-binding-service.js';
import type { ImChannelRouteType } from '../../models/bot-im-channel-binding.js';

const log = rootLogger.child({ component: 'im-gateway' });

export const IM_FORCE_NEW_TTL_SECONDS = 600;

export function forceNewKey(
  channelBindingId: string,
  userId: string,
  channelId = '',
  threadKey: string | null = null,
): string {
  const conversation = crypto
    .createHash('sha256')
    .update(`${channelId}:${threadKey ?? ''}`)
    .digest('hex')
    .slice(0, 16);
  return `im:conv:force-new:${channelBindingId}:${userId}:${conversation}`;
}

export interface DriveConversationInput {
  connection: Record<string, unknown>;
  channelBinding: Record<string, unknown>;
  binding: Record<string, unknown>;
  userId: string;
  tenantId: string;
  workspaceId: string;
  platform: string;
  routeType: ImChannelRouteType;
  channelId: string;
  threadKey: string | null;
  text: string;
}

export class ImConversationService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  private replyTarget(input: {
    connection: Record<string, unknown>;
    binding: Record<string, unknown>;
    channelId: string;
    threadKey: string | null;
  }): ImReplyTarget {
    return {
      connection: input.connection,
      binding: input.binding,
      platform: input.connection.platform as never,
      channelId: input.channelId,
      externalUserId: String(input.binding.externalUserId ?? ''),
      threadKey: input.threadKey,
    };
  }

  private async closeActiveMappings(
    input: DriveConversationInput,
  ): Promise<number> {
    const context = {
      tenantId: input.tenantId,
      userId: input.userId,
      appConnectionId: input.connection._id,
      platform: input.platform,
      channelId: input.channelId,
      threadKey: input.threadKey,
      status: 'ACTIVE' as const,
    };
    const result = await runWithSessionStoreContext(input.workspaceId, async () => {
      return await ImConversationMapping.updateMany(context as never, { $set: { status: 'CLOSED' } });
    });
    return result.modifiedCount ?? 0;
  }

  async handleNew(input: DriveConversationInput): Promise<{ status: 'DONE'; errorCode?: string | null }> {
    await this.closeActiveMappings(input);
    await this.redisFactory()
      .set(
        forceNewKey(String(input.channelBinding._id), input.userId, input.channelId, input.threadKey),
        '1',
        'EX',
        IM_FORCE_NEW_TTL_SECONDS,
      )
      .catch(() => undefined);
    await imReplyService.sendText(
      this.replyTarget(input),
      '已关闭当前会话，下一条消息将开启全新的 Bot 会话。',
    );
    return { status: 'DONE' };
  }

  async drive(input: DriveConversationInput): Promise<{ status: 'DONE' | 'SKIPPED'; errorCode?: string | null }> {
    const botId = String(input.channelBinding.botId);
    const channelBindingId = String(input.channelBinding._id);
    let forceNew = false;
    try {
      const marker = await this.redisFactory().getdel(
        forceNewKey(channelBindingId, input.userId, input.channelId, input.threadKey),
      );
      forceNew = marker === '1';
    } catch {
      forceNew = false;
    }

    if (forceNew) {
      // 仅关闭当前会话（channelId + threadKey）的 ACTIVE 映射，避免跨会话/线程污染
      await runWithSessionStoreContext(input.workspaceId, async () => {
        await ImConversationMapping.updateMany(
          {
            tenantId: input.tenantId,
            userId: input.userId,
            appConnectionId: input.connection._id,
            platform: input.platform,
            channelId: input.channelId,
            threadKey: input.threadKey,
            status: 'ACTIVE',
          } as never,
          { $set: { status: 'CLOSED' } },
        );
      }).catch(() => undefined);
    }

    let existingMapping: Record<string, unknown> | null = null;
    if (!forceNew) {
      existingMapping = (await ImConversationMapping.findOne({
        tenantId: input.tenantId,
        userId: input.userId,
        appConnectionId: input.connection._id,
        platform: input.platform,
        channelId: input.channelId,
        threadKey: input.threadKey,
        status: 'ACTIVE',
      } as never)
        .sort({ updatedAt: -1, _id: -1 })
        .lean()) as unknown as Record<string, unknown> | null;
    }

    let botSessionId: string | null = null;
    if (existingMapping?.botSessionId) {
      const session = await Session.findById(existingMapping.botSessionId).lean();
      const valid =
        session &&
        String(session.userId) === String(input.userId) &&
        String(session.botId ?? '') === botId &&
        session.status !== 'ended';
      if (valid) {
        botSessionId = String(session._id);
      } else {
        await runWithSessionStoreContext(input.workspaceId, async () => {
          await ImConversationMapping.updateOne(
            { _id: existingMapping!._id },
            { $set: { status: 'CLOSED' } },
          );
        }).catch(() => undefined);
        existingMapping = null;
      }
    }

    if (!botSessionId) {
      let opened;
      try {
        opened = await projectBotRuntime.openBotSession(input.userId, botId, forceNew);
      } catch (err) {
        log.warn({ err, botId, userId: input.userId }, 'im open bot session failed');
        await imReplyService.sendText(
          this.replyTarget(input),
          `Bot 当前暂不可用，请稍后重试或前往 Web 端查看。\n${config.frontendUrl.replace(/\/+$/, '')}/bots/${botId}`,
        );
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_BOT_UNAVAILABLE };
      }
      if (!opened.session) {
        const code = opened.errorCode ?? 'CONTROLLER_OFFLINE';
        const base = config.frontendUrl.replace(/\/+$/, '');
        let message: string;
        if (code === 'WORKSPACE_READ_ONLY') {
          message = `当前工作区为只读，无法在 IM 中开启该项目 Bot 会话。请前往 Web 端查看或切换工作区。\n${base}/bots/${botId}`;
        } else if (
          code === 'CONTROLLER_OFFLINE' ||
          code === 'CONTROLLER_NOT_FOUND' ||
          code === 'CLOUD_HOST_WAKE_FAILED' ||
          code === 'CLOUD_HOST_WAKE_IN_PROGRESS' ||
          code === 'WORKING_DIRECTORY_NOT_FOUND'
        ) {
          message = `项目 Bot 的控制器离线或云电脑暂不可用，请稍后在 Web 端确认状态。\n${base}/bots/${botId}`;
        } else {
          message = `Bot 当前暂不可用，请稍后重试或前往 Web 端查看。\n${base}/bots/${botId}`;
        }
        await imReplyService.sendText(this.replyTarget(input), message);
        return {
          status: 'SKIPPED',
          errorCode:
            code === 'WORKSPACE_READ_ONLY'
              ? IM_INTERNAL_REASONS.IM_WORKSPACE_READ_ONLY
              : IM_INTERNAL_REASONS.IM_BOT_UNAVAILABLE,
        };
      }
      const session = opened.session as Record<string, unknown>;
      const sessionId = String(session.id ?? session._id ?? '');
      const owned =
        String(session.userId ?? input.userId) === String(input.userId) &&
        String(session.botId ?? botId) === botId &&
        session.status !== 'ended';
      if (!sessionId || !owned) {
        await imReplyService.sendText(
          this.replyTarget(input),
          `Bot 会话状态异常，请稍后重试或前往 Web 端查看。\n${config.frontendUrl.replace(/\/+$/, '')}/bots/${botId}`,
        );
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_BOT_UNAVAILABLE };
      }
      botSessionId = sessionId;
    }

    try {
      await sessionMessageService.sendUserMessage(input.userId, botSessionId, {
        type: 'text',
        content: input.text,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn({ err, botId, botSessionId, userId: input.userId }, 'im send user message failed');
      if (message === 'session is ended') {
        await runWithSessionStoreContext(input.workspaceId, async () => {
          await ImConversationMapping.updateMany(
            {
              userId: input.userId,
              appConnectionId: input.connection._id,
              platform: input.platform,
              channelId: input.channelId,
              threadKey: input.threadKey,
              status: 'ACTIVE',
            } as never,
            { $set: { status: 'CLOSED' } },
          );
        }).catch(() => undefined);
        await imReplyService.sendText(
          this.replyTarget(input),
          `当前会话已结束，请发送 /new 开启新会话。\n${config.frontendUrl.replace(/\/+$/, '')}/bots/${botId}`,
        );
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_BOT_UNAVAILABLE };
      }
      if (
        message === 'CONTROLLER_OFFLINE' ||
        message === 'CLOUD_HOST_WAKE_FAILED' ||
        message === 'CLOUD_HOST_WAKE_IN_PROGRESS'
      ) {
        await imReplyService.sendText(
          this.replyTarget(input),
          `项目 Bot 的控制器离线或云电脑暂不可用，请稍后在 Web 端确认状态。\n${config.frontendUrl.replace(/\/+$/, '')}/bots/${botId}`,
        );
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_BOT_UNAVAILABLE };
      }
      await imReplyService.sendText(
        this.replyTarget(input),
        `消息发送失败，请稍后重试或前往 Web 端查看。\n${config.frontendUrl.replace(/\/+$/, '')}/bots/${botId}`,
      );
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_BOT_UNAVAILABLE };
    }

    const now = new Date();
    const conversationKey = input.threadKey ?? `${input.channelId}:${input.userId}`;
    await runWithSessionStoreContext(input.workspaceId, async () => {
      if (existingMapping && String(existingMapping.botSessionId) === botSessionId) {
        await ImConversationMapping.updateOne(
          { _id: existingMapping._id },
          {
            $set: {
              lastInboundAt: now,
              channelBindingId: input.channelBinding._id,
              botId,
            },
          },
        );
      } else {
        // 同一会话最多一个 ACTIVE 映射：先关闭该会话旧 ACTIVE（含并发/重放场景），再建档
        await ImConversationMapping.updateMany(
          {
            tenantId: input.tenantId,
            userId: input.userId,
            appConnectionId: input.connection._id,
            platform: input.platform,
            channelId: input.channelId,
            threadKey: input.threadKey,
            status: 'ACTIVE',
          } as never,
          { $set: { status: 'CLOSED' } },
        );
        await ImConversationMapping.create({
          userId: input.userId,
          tenantId: input.tenantId,
          workspaceId: input.workspaceId,
          appConnectionId: input.connection._id,
          platform: input.platform,
          channelBindingId: input.channelBinding._id,
          botId,
          routeType: input.routeType,
          channelId: input.channelId,
          threadKey: input.threadKey,
          conversationKey,
          botSessionId,
          status: 'ACTIVE',
          lastInboundAt: now,
        } as never);
      }
      await BotImChannelBinding.updateOne(
        { _id: input.channelBinding._id },
        { $set: { lastMessageAt: now } },
      );
    });
    await ImUserBinding.updateOne(
      { _id: input.binding._id },
      { $set: { lastUsedAt: now } },
    ).catch(() => undefined);

    return { status: 'DONE' };
  }
}

export const imConversationService = new ImConversationService();
