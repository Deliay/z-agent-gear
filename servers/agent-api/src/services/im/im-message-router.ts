import { BotImChannelBinding, type ImChannelRouteType } from '../../models/bot-im-channel-binding.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import type { ImPlatform } from '../../models/im-app-connection.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { IM_ERRORS, IM_INTERNAL_REASONS } from './im-errors.js';
import { imUserBindingService } from './im-user-binding-service.js';
import { imConversationService } from './im-conversation-service.js';
import { imReplyService, type ImReplyTarget } from './im-reply-service.js';
import { imActionService } from './im-action-service.js';
import {
  resolveImActorWorkspace,
  runWithImUserWorkspace,
  type ImActorContext,
} from './im-workspace-context.js';

const log = rootLogger.child({ component: 'im-inbound-worker' });

export interface RouteOutcome {
  status: 'DONE' | 'SKIPPED';
  errorCode?: string | null;
}

function detectRouteType(event: Record<string, unknown>): ImChannelRouteType {
  const hint = event.routeTypeHint;
  if (hint === 'DM' || hint === 'GROUP' || hint === 'CHANNEL') return hint;
  // 缺失/未知路由类型不得默认为 DM，否则未知公开频道可能绕过 @Bot 门禁
  return 'GROUP';
}

function replyTargetFor(input: {
  connection: Record<string, unknown>;
  binding?: Record<string, unknown> | null;
  event: Record<string, unknown>;
}): ImReplyTarget {
  const binding = input.binding ?? null;
  return {
    connection: input.connection,
    binding,
    platform: input.connection.platform as ImPlatform,
    routeType:
      input.event.routeTypeHint === 'CHANNEL'
        ? 'CHANNEL'
        : input.event.routeTypeHint === 'GROUP'
          ? 'GROUP'
          : input.event.routeTypeHint === 'DM'
            ? 'DM'
            : 'GROUP',
    channelId: (input.event.channelId as string | null) ?? null,
    externalUserId:
      (binding?.externalUserId as string | undefined) ??
      (input.event.externalUserId as string | undefined) ??
      null,
    threadKey: (input.event.threadKey as string | null) ?? null,
    messageId: (input.event.messageId as string | null) ?? null,
  };
}

export class ImMessageRouter {
  async routeEvent(
    event: Record<string, unknown>,
    connection: Record<string, unknown>,
  ): Promise<RouteOutcome> {
    if (!connection || connection.deletedAt || !connection.enabled) {
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_CONNECTION_DISABLED };
    }
    const eventKind = String(event.eventKind ?? 'MESSAGE');
    if (eventKind === 'CHALLENGE' || eventKind === 'OTHER') {
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_CHANNEL_NOT_BOUND };
    }
    const platform = String(connection.platform ?? event.platform ?? '') as ImPlatform;
    const tenantId = String(connection.tenantId ?? '');
    const connectionId = String(connection._id ?? event.connectionId ?? '');
    const externalUserId = (event.externalUserId as string | null) ?? null;
    const channelId = (event.channelId as string | null) ?? externalUserId ?? null;
    const threadKey = (event.threadKey as string | null) ?? null;

    if (eventKind === 'ACTION_CALLBACK') {
      if (!externalUserId) {
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
      }
      const binding = await imUserBindingService.resolveActiveByExternal(
        tenantId,
        connectionId,
        platform,
        externalUserId,
      );
      if (!binding) {
        await imReplyService.sendBindingGuide(
          replyTargetFor({ connection, binding: null, event }),
        );
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
      }
      const result = await imActionService.executeFromActionPayload(event, connection);
      await imReplyService.sendActionResult(
        replyTargetFor({ connection, binding, event }),
        result,
      );
      return { status: 'DONE' };
    }

    const text = String(event.text ?? '').trim();
    const trimmed = text.trim();

    // /zag link <code> 是未绑定用户唯一允许产生绑定状态变更的指令
    const zagLinkMatch = /^\/zag\s+link(?:\s+(\S+))?/i.exec(trimmed);
    if (zagLinkMatch) {
      const code = zagLinkMatch[1] ?? '';
      try {
        if (!externalUserId) throw new Error('IM_LINK_CODE_INVALID');
        const binding = await imUserBindingService.consumeLinkCode(
          {
            platform,
            externalUserId,
            displayName: (event.displayName as string | null) ?? null,
            connectionId,
            text: trimmed,
          },
          code,
        );
        await imReplyService.sendText(
          replyTargetFor({ connection, binding: null, event }),
          '绑定成功。现在可以在已绑定的 IM 频道向 Bot 发送消息；发送 /help 查看可用指令。',
        );
        return { status: 'DONE' };
      } catch (err) {
        const message = err instanceof Error ? err.message : '';
        if (message === IM_ERRORS.bindingConflict) {
          await imReplyService.sendText(
            replyTargetFor({ connection, binding: null, event }),
            '该 IM 账号已绑定到其他用户，请先由原用户在设置中心解绑后再试。',
          );
        } else {
          await imReplyService.sendText(
            replyTargetFor({ connection, binding: null, event }),
            '绑定码无效或已过期，请回到设置中心重新生成。/ 设置中心 > IM 集成',
          );
        }
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
      }
    }

    if (!externalUserId) {
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
    }

    const routeType = detectRouteType(event);
    const isPublicRoute = routeType === 'GROUP' || routeType === 'CHANNEL';
    const isSlashCommand = /^\//.test(trimmed);
    if (isPublicRoute && event.mentionBot !== true && !isSlashCommand) {
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_CHANNEL_NOT_BOUND };
    }

    // 绑定解析先行：/help、审批快捷指令与未知斜杠指令不依赖 Bot 频道绑定（通知卡片 DM 可直接审批）
    const binding = await imUserBindingService.resolveActiveByExternal(
      tenantId,
      connectionId,
      platform,
      externalUserId,
    );

    // /help：不读工作区/频道绑定；未绑定用户仅回一次性绑定引导
    if (/^\/help$/i.test(trimmed)) {
      if (!binding) {
        await imReplyService.sendBindingGuide(replyTargetFor({ connection, binding: null, event }));
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
      }
      await imReplyService.sendHelp(replyTargetFor({ connection, binding, event }));
      return { status: 'DONE' };
    }

    // 审批快捷指令：一次性短码；不依赖 Bot 频道绑定
    if (/^\/(approve|always|deny|accept|decline|pick|cancel|reject)(?:\s|$)/i.test(trimmed)) {
      if (!binding) {
        await imReplyService.sendBindingGuide(replyTargetFor({ connection, binding: null, event }));
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
      }
      const replyTarget = replyTargetFor({ connection, binding, event });
      const parts = trimmed.split(/\s+/);
      const command = parts[0].toLowerCase();
      const code = parts[1] ?? '';
      const args = parts.slice(2);
      if (!code) {
        await imReplyService.sendText(replyTarget, '缺少操作短码，请使用诸如 /approve <短码> 的格式。');
        return { status: 'DONE' };
      }
      const result = await imActionService.executeFromText({
        binding,
        platform,
        connectionId,
        command,
        code,
        args,
        reason: command === '/reject' ? args.join(' ').trim() || null : null,
        input: command === '/approve' ? args.join(' ').trim() || null : null,
      });
      await imReplyService.sendActionResult(replyTarget, result);
      return { status: 'DONE' };
    }

    // 未知斜杠指令：提示帮助，不触发任务/不创建会话
    if (/^\//.test(trimmed) && !/^\/new(?:\s|$)/i.test(trimmed)) {
      if (!binding) {
        await imReplyService.sendBindingGuide(replyTargetFor({ connection, binding: null, event }));
        return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
      }
      await imReplyService.sendText(
        replyTargetFor({ connection, binding, event }),
        '未知指令。发送 /help 查看可用指令。',
      );
      return { status: 'DONE' };
    }

    // 频道路由匹配（仅 /new 与普通消息需要）：DM 启用精确 > 启用默认 *；存在停用精确时不回落默认
    const exact = await BotImChannelBinding.findOne({
      tenantId,
      appConnectionId: connectionId,
      platform,
      routeType,
      channelId,
    }).lean();
    let channelBinding: Record<string, unknown> | null = null;
    if (exact) {
      if (exact.enabled) channelBinding = exact as unknown as Record<string, unknown>;
    } else if (routeType === 'DM') {
      const fallback = await BotImChannelBinding.findOne({
        tenantId,
        appConnectionId: connectionId,
        platform,
        routeType: 'DM',
        channelId: '*',
        enabled: true,
      }).lean();
      if (fallback) channelBinding = fallback as unknown as Record<string, unknown>;
    }
    if (!channelBinding) {
      // 未命中频道/未绑定频道：静默忽略，不向未绑定用户/未知频道回引导（防 Bot 存在性泄露）
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_CHANNEL_NOT_BOUND };
    }

    if (!binding) {
      await imReplyService.sendBindingGuide(replyTargetFor({ connection, binding: null, event }));
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_UNBOUND_USER };
    }
    const replyTarget = replyTargetFor({ connection, binding, event });

    // 解析工作区访问权限（无权限统一脱敏拒绝，不泄露工作区/Bot 名称或存在性）
    let actor: ImActorContext;
    try {
      actor = await resolveImActorWorkspace(
        String(binding.userId),
        String(channelBinding.workspaceId),
        tenantId,
      );
    } catch {
      await imReplyService.sendWorkspaceDenied(replyTarget);
      return { status: 'SKIPPED', errorCode: IM_INTERNAL_REASONS.IM_WORKSPACE_ACCESS_DENIED };
    }

    return runWithImUserWorkspace(actor, async () => {
      if (/^\/new(?:\s|$)/i.test(trimmed)) {
        return imConversationService.handleNew({
          connection,
          channelBinding,
          binding,
          userId: String(binding.userId),
          tenantId,
          workspaceId: String(channelBinding.workspaceId),
          platform,
          routeType,
          channelId: channelId ?? externalUserId,
          threadKey,
          text: trimmed,
        });
      }
      return imConversationService.drive({
        connection,
        channelBinding,
        binding,
        userId: String(binding.userId),
        tenantId,
        workspaceId: String(channelBinding.workspaceId),
        platform,
        routeType,
        channelId: channelId ?? externalUserId,
        threadKey,
        text: trimmed,
      });
    });
  }
}

export const imMessageRouter = new ImMessageRouter();
