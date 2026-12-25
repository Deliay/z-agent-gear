import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { logger as rootLogger } from '../../observability/logger.js';
import { Bot, BOT_FILE_MAX_BYTES, BOT_MEMORY_MAX } from '../../models/bot.js';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { CloudHost } from '../../models/cloud-host.js';
import { Session } from '../../models/session.js';
import { WorkspaceBotMemory } from '../../models/workspace-bot-memory.js';
import { cloudWorkloadReader } from '../cloud-workload-reader.js';
import { sessionService } from '../session.js';
import { sessionQueueService } from '../session-queue.js';
import { waitForStartResult } from '../session-start-result.js';
import { cloudHostWakeService } from '../cloud-host-wake-service.js';
import { assertWorkspaceWritable, getWorkspaceContext } from '../workspace-context.js';
import { BOT_ERRORS, createBotError, PROJECT_MEMORY_NOTICE } from './bot-errors.js';
import { assembleBotContext } from './bot-context.js';
import { botMemoryCommandClient } from './bot-memory-command-client.js';

const log = rootLogger.child({ component: 'bot-project-runtime' });

export interface ProjectBotMemoryView {
  botId: string;
  contentMarkdown: string;
  sha256: string | null;
  syncedAt: string | null;
  isOfflineSnapshot: boolean;
  notice: string | null;
}

export interface OpenBotSessionResult {
  session: Record<string, unknown> | null;
  reused: boolean;
  errorCode:
    | 'CONTROLLER_OFFLINE'
    | 'CLOUD_HOST_WAKE_IN_PROGRESS'
    | 'CLOUD_HOST_WAKE_FAILED'
    | 'CONTROLLER_NOT_FOUND'
    | 'WORKING_DIRECTORY_NOT_FOUND'
    | 'HARNESS_NOT_AVAILABLE'
    | 'WORKSPACE_READ_ONLY'
    | null;
  errorMessage: string | null;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function toIso(date: unknown): string | null {
  if (!date) return null;
  if (date instanceof Date) return date.toISOString();
  if (typeof date === 'string') return date;
  return null;
}

export class ProjectBotRuntime {
  async writeInitialFiles(params: {
    userId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    soulMarkdown: string;
  }): Promise<{ soulSha256?: string; memorySha256?: string }> {
    const soul = await botMemoryCommandClient.writeBotFile({
      userId: params.userId,
      controllerId: params.controllerId,
      workingDirectoryId: params.workingDirectoryId,
      workingDirectoryPath: params.workingDirectoryPath,
      slug: params.slug,
      file: 'SOUL.md',
      content: params.soulMarkdown,
    });
    const mem = await botMemoryCommandClient.writeBotFile({
      userId: params.userId,
      controllerId: params.controllerId,
      workingDirectoryId: params.workingDirectoryId,
      workingDirectoryPath: params.workingDirectoryPath,
      slug: params.slug,
      file: 'MEMORY.md',
      content: '',
    });
    return { soulSha256: soul.sha256, memorySha256: mem.sha256 };
  }

  async writeSoulFile(params: {
    userId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    soulMarkdown: string;
  }): Promise<{ soulSha256?: string }> {
    const res = await botMemoryCommandClient.writeBotFile({
      userId: params.userId,
      controllerId: params.controllerId,
      workingDirectoryId: params.workingDirectoryId,
      workingDirectoryPath: params.workingDirectoryPath,
      slug: params.slug,
      file: 'SOUL.md',
      content: params.soulMarkdown,
    });
    return { soulSha256: res.sha256 };
  }

  private async loadProjectBotAndBinding(botId: string) {
    if (!mongoose.isValidObjectId(botId)) throw createBotError(BOT_ERRORS.botNotFound);
    const bot = await Bot.findById(botId).lean();
    if (!bot) throw createBotError(BOT_ERRORS.botNotFound);
    if (bot.scope !== 'PROJECT') throw createBotError(BOT_ERRORS.projectMemoryUnsupportedForWorkspace);
    const controller = bot.controllerId ? await Controller.findById(bot.controllerId).lean() : null;
    const wd = bot.workingDirectoryId ? await WorkingDirectory.findById(bot.workingDirectoryId).lean() : null;
    return { bot, controller, wd };
  }

  async readProjectMemory(userId: string, botId: string): Promise<ProjectBotMemoryView> {
    const { bot, controller, wd } = await this.loadProjectBotAndBinding(botId);

    const isOnline = controller?.status === 'online';
    if (!controller || !wd || !isOnline) {
      const cached = bot.memoryMarkdownCache ?? '';
      return {
        botId: String(bot._id),
        contentMarkdown: cached,
        sha256: cached ? sha256Hex(cached) : null,
        syncedAt: toIso(bot.memorySyncedAt),
        isOfflineSnapshot: true,
        notice: null,
      };
    }

    try {
      const file = await botMemoryCommandClient.readBotFile({
        userId,
        controllerId: String(controller._id),
        workingDirectoryId: String(wd._id),
        workingDirectoryPath: wd.path,
        slug: bot.slug,
        file: 'MEMORY.md',
      });
      const now = new Date();
      if (!getWorkspaceContext()?.readOnly) {
        await Bot.updateOne(
          { _id: bot._id },
          { $set: { memoryMarkdownCache: file.content, memorySyncedAt: now } },
        );
      }
      return {
        botId: String(bot._id),
        contentMarkdown: file.content,
        sha256: file.sha256,
        syncedAt: now.toISOString(),
        isOfflineSnapshot: false,
        notice: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'not found') {
        const now = new Date();
        if (!getWorkspaceContext()?.readOnly) {
          await Bot.updateOne(
            { _id: bot._id },
            { $set: { memoryMarkdownCache: '', memorySyncedAt: now } },
          );
        }
        return {
          botId: String(bot._id),
          contentMarkdown: '',
          sha256: sha256Hex(''),
          syncedAt: now.toISOString(),
          isOfflineSnapshot: false,
          notice: null,
        };
      }
      const cached = bot.memoryMarkdownCache ?? '';
      return {
        botId: String(bot._id),
        contentMarkdown: cached,
        sha256: cached ? sha256Hex(cached) : null,
        syncedAt: toIso(bot.memorySyncedAt),
        isOfflineSnapshot: true,
        notice: null,
      };
    }
  }

  async writeProjectMemory(
    userId: string,
    botId: string,
    contentMarkdown: string,
    expectedSha256?: string | null,
  ): Promise<ProjectBotMemoryView> {
    assertWorkspaceWritable(getWorkspaceContext());
    if (contentMarkdown.length > BOT_MEMORY_MAX || Buffer.byteLength(contentMarkdown, 'utf-8') > BOT_FILE_MAX_BYTES) {
      throw createBotError(BOT_ERRORS.memoryContentTooLarge);
    }
    const { bot, controller, wd } = await this.loadProjectBotAndBinding(botId);
    if (!controller || !wd || controller.status !== 'online') {
      throw createBotError(BOT_ERRORS.controllerOffline);
    }

    const res = await botMemoryCommandClient.writeBotFile({
      userId,
      controllerId: String(controller._id),
      workingDirectoryId: String(wd._id),
      workingDirectoryPath: wd.path,
      slug: bot.slug,
      file: 'MEMORY.md',
      content: contentMarkdown,
      expectedSha256,
    });

    const now = new Date();
    await Bot.updateOne(
      { _id: bot._id },
      { $set: { memoryMarkdownCache: contentMarkdown, memorySyncedAt: now } },
    );

    return {
      botId: String(bot._id),
      contentMarkdown,
      sha256: res.sha256,
      syncedAt: now.toISOString(),
      isOfflineSnapshot: false,
      notice: PROJECT_MEMORY_NOTICE(bot.slug),
    };
  }

  /**
   * 控制器就绪检查（供 openBotSession 与 sendUserMessage 共用）。
   * 仅 PROJECT 且 autoWakeCloudHost=true 且对应云电脑处于 STOPPED 时触发按需唤醒。
   */
  async ensureControllerReady(botId: string, userId: string): Promise<void> {
    const bot = await Bot.findById(botId).lean();
    if (!bot) throw createBotError(BOT_ERRORS.botNotFound);
    if (!bot.controllerId) throw createBotError(BOT_ERRORS.controllerOffline);

    const controller = await Controller.findById(bot.controllerId).lean();
    if (!controller) throw createBotError(BOT_ERRORS.controllerOffline);

    if (controller.type === 'cloud') {
      const host = await CloudHost.findOne({ controllerId: controller._id, deletedAt: null }).lean();
      if (!host) throw createBotError(BOT_ERRORS.controllerOffline);
      if (host.status === 'RUNNING' && controller.status === 'online') {
        return;
      }
      if ((host.status === 'STOPPED' || host.status === 'STARTING') && bot.scope === 'PROJECT' && bot.autoWakeCloudHost) {
        await cloudHostWakeService.wakeAndWait({
          cloudHostId: String(host._id),
          userId,
        });
        return;
      }
      throw createBotError(BOT_ERRORS.controllerOffline);
    }

    if (controller.status !== 'online') {
      log.info({ botId, controllerId: String(controller._id) }, 'project.controller_offline');
      throw createBotError(BOT_ERRORS.controllerOffline);
    }
  }

  async openBotSession(
    userId: string,
    botId: string,
    forceNew = false,
  ): Promise<OpenBotSessionResult> {
    const ctx = getWorkspaceContext();
    if (!ctx) throw createBotError(BOT_ERRORS.workspaceNotFound);
    if (!mongoose.isValidObjectId(botId)) throw createBotError(BOT_ERRORS.botNotFound);

    const bot = await Bot.findById(botId).lean();
    if (!bot) throw createBotError(BOT_ERRORS.botNotFound);

    const isHostedBot = bot.scope === 'WORKSPACE' && bot.runtimeMode === 'HOSTED';
    const expectedRuntimeKind = isHostedBot ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER';

    // 分流 1：WORKSPACE + HOSTED（允许只读工作区成员创建/复用自己的托管会话）
    if (isHostedBot) {
      if (!forceNew) {
        const existing = await Session.findOne({
          userId,
          workspaceId: ctx.id,
          botId: bot._id,
          runtimeKind: expectedRuntimeKind,
          status: { $ne: 'ended' },
          archivedAt: null,
        })
          .sort({ createdAt: -1, _id: -1 })
          .lean();
        if (existing) {
          log.info({ botId, sessionId: String(existing._id), userId }, 'project.session.reuse');
          return {
            session: sessionService.mapSession(existing as unknown as Record<string, unknown>),
            reused: true,
            errorCode: null,
            errorMessage: null,
          };
        }
      }
      const created = await sessionService.createHosted({
        userId,
        tenantId: ctx.tenantId,
        workspaceId: ctx.id,
        botId: String(bot._id),
        title: bot.name,
      });
      return {
        session: created,
        reused: false,
        errorCode: null,
        errorMessage: null,
      };
    }

    // 分流 2：控制器 Bot（PROJECT 或 WORKSPACE+CONTROLLER）
    // 门禁与控制器就绪校验必须先于会话复用
    if (ctx.readOnly) {
      return {
        session: null,
        reused: false,
        errorCode: 'WORKSPACE_READ_ONLY',
        errorMessage: BOT_ERRORS.workspaceReadOnly,
      };
    }

    if (!bot.controllerId) {
      return {
        session: null,
        reused: false,
        errorCode: 'CONTROLLER_NOT_FOUND',
        errorMessage: BOT_ERRORS.controllerNotFound,
      };
    }
    const controller = await Controller.findById(bot.controllerId).lean();
    if (!controller) {
      return {
        session: null,
        reused: false,
        errorCode: 'CONTROLLER_NOT_FOUND',
        errorMessage: BOT_ERRORS.controllerNotFound,
      };
    }
    if (!bot.workingDirectoryId) {
      return {
        session: null,
        reused: false,
        errorCode: 'WORKING_DIRECTORY_NOT_FOUND',
        errorMessage: BOT_ERRORS.workingDirectoryNotFound,
      };
    }
    const wd = await WorkingDirectory.findOne({
      _id: bot.workingDirectoryId,
      controllerId: controller._id,
    }).lean();
    if (!wd || wd.isEnabled === false) {
      return {
        session: null,
        reused: false,
        errorCode: 'WORKING_DIRECTORY_NOT_FOUND',
        errorMessage: BOT_ERRORS.workingDirectoryNotFound,
      };
    }

    try {
      await this.ensureControllerReady(String(bot._id), userId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : BOT_ERRORS.controllerOffline;
      const errorCode =
        msg === BOT_ERRORS.cloudHostWakeInProgress
          ? 'CLOUD_HOST_WAKE_IN_PROGRESS'
          : msg === BOT_ERRORS.cloudHostWakeFailed
            ? 'CLOUD_HOST_WAKE_FAILED'
            : 'CONTROLLER_OFFLINE';
      return {
        session: null,
        reused: false,
        errorCode,
        errorMessage: msg,
      };
    }

    if (!forceNew) {
      const existing = await Session.findOne({
        userId,
        workspaceId: ctx.id,
        botId: bot._id,
        runtimeKind: expectedRuntimeKind,
        controllerId: controller._id,
        workingDirectoryId: wd._id,
        status: { $ne: 'ended' },
        archivedAt: null,
      })
        .sort({ createdAt: -1, _id: -1 })
        .lean();
      if (existing) {
        log.info({ botId, sessionId: String(existing._id), userId }, 'project.session.reuse');
        return {
          session: sessionService.mapSession(existing as unknown as Record<string, unknown>),
          reused: true,
          errorCode: null,
          errorMessage: null,
        };
      }
    }

    // 装配 botContext（PROJECT 从仓库读最新 SOUL.md/MEMORY.md；WORKSPACE+CONTROLLER 仅读库字段）
    let soulMarkdown = '';
    let memoryMarkdown = '';
    if (bot.scope === 'PROJECT') {
      soulMarkdown = bot.soulMarkdownCache ?? '';
      memoryMarkdown = bot.memoryMarkdownCache ?? '';
      try {
        const soulRes = await botMemoryCommandClient.readBotFile({
          userId,
          controllerId: String(controller._id),
          workingDirectoryId: String(wd._id),
          workingDirectoryPath: wd.path,
          slug: bot.slug,
          file: 'SOUL.md',
        });
        soulMarkdown = soulRes.content;
        await Bot.updateOne(
          { _id: bot._id },
          { $set: { soulMarkdownCache: soulRes.content, soulSyncedAt: new Date() } },
        );
      } catch {
        // missing/error falls back to cache/empty without blocking session open
      }
      try {
        const memRes = await botMemoryCommandClient.readBotFile({
          userId,
          controllerId: String(controller._id),
          workingDirectoryId: String(wd._id),
          workingDirectoryPath: wd.path,
          slug: bot.slug,
          file: 'MEMORY.md',
        });
        memoryMarkdown = memRes.content;
        await Bot.updateOne(
          { _id: bot._id },
          { $set: { memoryMarkdownCache: memRes.content, memorySyncedAt: new Date() } },
        );
      } catch {
        // missing/error falls back to cache/empty
      }
    } else {
      soulMarkdown = bot.soulMarkdown ?? '';
      const memDoc = await WorkspaceBotMemory.findOne({ botId: bot._id }).lean();
      memoryMarkdown = memDoc?.contentMarkdown ?? '';
    }

    const botContext = assembleBotContext({
      name: bot.name,
      description: bot.description,
      soulMarkdown,
      memoryMarkdown,
      scope: bot.scope as 'WORKSPACE' | 'PROJECT',
    });

    let acpServerType = bot.defaultHarnessKey ?? '';
    if (!acpServerType) {
      const workloads = await cloudWorkloadReader.listHarnessWorkloads(ctx.tenantId).catch(() => []);
      acpServerType = workloads[0]?.harnessKey ?? 'opencode';
    }

    const acpStartRequestId = `bot_${crypto.randomUUID()}`;
    let created: Record<string, unknown>;
    try {
      created = await sessionService.create(userId, {
        controllerId: String(controller._id),
        workingDirectoryId: String(wd._id),
        acpServerType,
        modeId: bot.defaultModeId ?? undefined,
        modelId: bot.defaultModelId ? String(bot.defaultModelId) : undefined,
        bot: {
          botId: String(bot._id),
          botContext,
          acpStartRequestId,
          enabledToolGroups: Array.isArray(bot.enabledToolGroups) ? bot.enabledToolGroups : [],
          title: bot.name,
        },
      });
    } catch (err) {
      return {
        session: null,
        reused: false,
        errorCode: 'HARNESS_NOT_AVAILABLE',
        errorMessage: err instanceof Error ? err.message : 'HARNESS_NOT_AVAILABLE',
      };
    }

    const newSessionId = String(created.id);
    const outcome = await waitForStartResult(acpStartRequestId);
    if (outcome.kind !== 'success') {
      await sessionService.delete(newSessionId, userId, { skipAckWait: true }).catch(() => undefined);
      return {
        session: null,
        reused: false,
        errorCode: 'HARNESS_NOT_AVAILABLE',
        errorMessage: outcome.kind === 'failed' && outcome.error ? outcome.error : 'HARNESS_NOT_AVAILABLE',
      };
    }

    if (outcome.contextDelivery === 'failed' || outcome.contextDelivery === null) {
      log.info({ botId, sessionId: newSessionId }, 'project.context_delivery_failed');
      try {
        await sessionQueueService.enqueue(newSessionId, userId, { content: botContext });
        log.info({ botId, sessionId: newSessionId }, 'project.fallback_context_enqueued');
      } catch (err) {
        await sessionService.delete(newSessionId, userId, { skipAckWait: true }).catch(() => undefined);
        return {
          session: null,
          reused: false,
          errorCode: 'HARNESS_NOT_AVAILABLE',
          errorMessage: err instanceof Error ? err.message : 'HARNESS_NOT_AVAILABLE',
        };
      }
    }

    log.info({ botId, sessionId: newSessionId, userId }, 'project.session.create');
    return {
      session: created,
      reused: false,
      errorCode: null,
      errorMessage: null,
    };
  }
}

export const projectBotRuntime = new ProjectBotRuntime();
