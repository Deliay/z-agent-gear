import mongoose from 'mongoose';
import { logger as rootLogger } from '../../observability/logger.js';
import { Bot, BOT_MEMORY_MAX, BOT_MEMORY_SUMMARY_MAX } from '../../models/bot.js';
import { WorkspaceBotMemory } from '../../models/workspace-bot-memory.js';
import {
  WorkspaceBotMemoryEvent,
  type WorkspaceBotMemoryEventAction,
} from '../../models/workspace-bot-memory-event.js';
import { User } from '../../models/user.js';
import { assertWorkspaceWritable, getWorkspaceContext } from '../workspace-context.js';
import { BOT_ERRORS, createBotError } from './bot-errors.js';

const log = rootLogger.child({ component: 'bot-memory' });

export interface WorkspaceBotMemoryView {
  botId: string;
  contentMarkdown: string;
  version: number;
  updatedAt: string;
}

export interface WorkspaceBotMemoryEventView {
  id: string;
  botId: string;
  version: number;
  action: WorkspaceBotMemoryEventAction;
  contentMarkdown: string;
  actorName: string;
  summary: string | null;
  sourceSessionId: string | null;
  createdAt: string;
}

export interface MemoryActor {
  id: string | null;
  name: string;
}

function toIso(date: unknown): string {
  if (date instanceof Date) return date.toISOString();
  if (typeof date === 'string') return date;
  return new Date().toISOString();
}

function mapMemory(doc: {
  botId: unknown;
  contentMarkdown?: string | null;
  version?: number | null;
  updatedAt?: unknown;
}): WorkspaceBotMemoryView {
  return {
    botId: String(doc.botId),
    contentMarkdown: doc.contentMarkdown ?? '',
    version: doc.version ?? 1,
    updatedAt: toIso(doc.updatedAt),
  };
}

function mapEvent(doc: {
  _id: unknown;
  botId: unknown;
  version: number;
  action: string;
  contentMarkdown?: string | null;
  actorName: string;
  summary?: string | null;
  sourceSessionId?: unknown;
  createdAt?: unknown;
}): WorkspaceBotMemoryEventView {
  return {
    id: String(doc._id),
    botId: String(doc.botId),
    version: doc.version,
    action: doc.action as WorkspaceBotMemoryEventAction,
    contentMarkdown: doc.contentMarkdown ?? '',
    actorName: doc.actorName,
    summary: doc.summary ?? null,
    sourceSessionId: doc.sourceSessionId ? String(doc.sourceSessionId) : null,
    createdAt: toIso(doc.createdAt),
  };
}

async function resolveActorName(actorId: string | null, fallbackName?: string): Promise<string> {
  if (fallbackName && fallbackName.trim()) return fallbackName.trim();
  if (!actorId) return '系统自动提炼';
  if (!mongoose.isValidObjectId(actorId)) return actorId;
  const user = await User.findById(actorId).select('username displayName name email').lean() as
    | { displayName?: string; name?: string; username?: string; email?: string }
    | null;
  return user?.displayName || user?.name || user?.username || user?.email || '用户';
}

export class WorkspaceBotMemoryService {
  private async loadWorkspaceBot(botId: string) {
    if (!mongoose.isValidObjectId(botId)) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }
    const bot = await Bot.findById(botId).lean();
    if (!bot) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }
    if (bot.scope !== 'WORKSPACE') {
      throw createBotError(BOT_ERRORS.workspaceMemoryUnsupportedForProject);
    }
    return bot;
  }

  async ensureInitialMemory(
    bot: { _id: unknown; userId: unknown; tenantId: unknown; workspaceId: unknown },
    actor: MemoryActor,
  ): Promise<WorkspaceBotMemoryView> {
    const actorName = await resolveActorName(actor.id, actor.name);
    const botObjId = new mongoose.Types.ObjectId(String(bot._id));
    const userObjId = new mongoose.Types.ObjectId(String(bot.userId));
    const tenantObjId = new mongoose.Types.ObjectId(String(bot.tenantId));
    const workspaceObjId = new mongoose.Types.ObjectId(String(bot.workspaceId));
    const actorObjId = actor.id && mongoose.isValidObjectId(actor.id)
      ? new mongoose.Types.ObjectId(actor.id)
      : null;

    const memory = await WorkspaceBotMemory.create({
      userId: userObjId,
      tenantId: tenantObjId,
      workspaceId: workspaceObjId,
      botId: botObjId,
      contentMarkdown: '',
      version: 1,
      updatedBy: actorObjId,
    });
    try {
      await WorkspaceBotMemoryEvent.create({
        userId: userObjId,
        tenantId: tenantObjId,
        workspaceId: workspaceObjId,
        botId: botObjId,
        version: 1,
        action: 'CREATE',
        contentMarkdown: '',
        actorName,
        actorId: actorObjId,
        summary: null,
        sourceSessionId: null,
        createdAt: new Date(),
      });
    } catch (err) {
      await WorkspaceBotMemory.deleteOne({ _id: memory._id }).catch(() => undefined);
      log.error({ err, botId: String(bot._id) }, 'memory.event.rollback');
      throw err;
    }
    return mapMemory(memory);
  }

  async getMemory(botId: string): Promise<WorkspaceBotMemoryView | null> {
    if (!getWorkspaceContext()) throw createBotError(BOT_ERRORS.workspaceNotFound);
    await this.loadWorkspaceBot(botId);
    const doc = await WorkspaceBotMemory.findOne({ botId }).lean();
    if (!doc) return null;
    return mapMemory(doc);
  }

  async getEvents(
    botId: string,
    limit = 50,
    before?: string | null,
  ): Promise<WorkspaceBotMemoryEventView[]> {
    if (!getWorkspaceContext()) throw createBotError(BOT_ERRORS.workspaceNotFound);
    await this.loadWorkspaceBot(botId);
    const clampedLimit = Math.max(1, Math.min(200, Number.isFinite(limit) ? Math.floor(limit) : 50));
    const filter: Record<string, unknown> = { botId: new mongoose.Types.ObjectId(botId) };

    if (before && before.trim()) {
      const trimmed = before.trim();
      if (mongoose.isValidObjectId(trimmed)) {
        const cursor = await WorkspaceBotMemoryEvent.findOne({
          _id: new mongoose.Types.ObjectId(trimmed),
          botId: new mongoose.Types.ObjectId(botId),
        })
          .select('createdAt _id')
          .lean();
        if (cursor) {
          filter.$or = [
            { createdAt: { $lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
          ];
        } else {
          return [];
        }
      } else {
        const parsedDate = new Date(trimmed);
        if (!Number.isNaN(parsedDate.getTime())) {
          filter.createdAt = { $lt: parsedDate };
        }
      }
    }

    const docs = await WorkspaceBotMemoryEvent.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(clampedLimit)
      .lean();
    return docs.map(mapEvent);
  }

  private async mutate(params: {
    botId: string;
    contentMarkdown: string;
    action: WorkspaceBotMemoryEventAction;
    actor: MemoryActor;
    expectedVersion?: number | null;
    summary?: string | null;
    sourceSessionId?: string | null;
  }): Promise<WorkspaceBotMemoryView> {
    assertWorkspaceWritable(getWorkspaceContext());
    if (params.contentMarkdown.length > BOT_MEMORY_MAX) {
      throw createBotError(BOT_ERRORS.memoryContentTooLarge);
    }
    const bot = await this.loadWorkspaceBot(params.botId);

    const current = await WorkspaceBotMemory.findOne({ botId: bot._id }).lean();
    if (!current) {
      throw createBotError(BOT_ERRORS.memoryNotFound);
    }

    if (params.expectedVersion != null) {
      if (!Number.isInteger(params.expectedVersion) || params.expectedVersion < 1) {
        throw createBotError(BOT_ERRORS.memoryVersionConflict);
      }
      if (current.version !== params.expectedVersion) {
        log.warn({ botId: params.botId, expectedVersion: params.expectedVersion, actualVersion: current.version }, 'memory.local.conflict');
        throw createBotError(BOT_ERRORS.memoryVersionConflict);
      }
    }

    const expectedVersion = params.expectedVersion ?? current.version;
    const nextVersion = expectedVersion + 1;
    const actorObjId = params.actor.id && mongoose.isValidObjectId(params.actor.id)
      ? new mongoose.Types.ObjectId(params.actor.id)
      : null;

    const updated = await WorkspaceBotMemory.findOneAndUpdate(
      { botId: bot._id, version: expectedVersion },
      {
        $set: {
          contentMarkdown: params.contentMarkdown,
          updatedBy: actorObjId,
        },
        $inc: { version: 1 },
      },
      { returnDocument: 'after', lean: true },
    );

    if (!updated) {
      log.warn({ botId: params.botId, expectedVersion }, 'memory.local.conflict');
      throw createBotError(BOT_ERRORS.memoryVersionConflict);
    }

    const actorName = await resolveActorName(params.actor.id, params.actor.name);
    const trimmedSummary = params.summary ? params.summary.trim().slice(0, BOT_MEMORY_SUMMARY_MAX) : null;
    const sourceSessionObjId = params.sourceSessionId && mongoose.isValidObjectId(params.sourceSessionId)
      ? new mongoose.Types.ObjectId(params.sourceSessionId)
      : null;

    try {
      await WorkspaceBotMemoryEvent.create({
        userId: bot.userId,
        tenantId: bot.tenantId,
        workspaceId: bot.workspaceId,
        botId: bot._id,
        version: updated.version ?? nextVersion,
        action: params.action,
        contentMarkdown: params.contentMarkdown,
        actorName,
        actorId: actorObjId,
        summary: trimmedSummary,
        sourceSessionId: sourceSessionObjId,
        createdAt: new Date(),
      });
    } catch (err) {
      // 事件写入失败，按新版本条件回滚业务行，避免半提交
      await WorkspaceBotMemory.updateOne(
        { botId: bot._id, version: updated.version },
        {
          $set: {
            contentMarkdown: current.contentMarkdown,
            version: current.version,
            updatedBy: current.updatedBy ?? null,
          },
        },
      ).catch(() => undefined);
      log.error({ err, botId: params.botId, version: updated.version }, 'memory.event.rollback');
      throw err;
    }

    log.info(
      { botId: params.botId, version: updated.version, action: params.action },
      params.action === 'REVERT' ? 'memory.local.revert' : 'memory.local.write',
    );
    return mapMemory(updated);
  }

  async update(params: {
    botId: string;
    contentMarkdown: string;
    summary?: string | null;
    expectedVersion?: number | null;
    actor: MemoryActor;
  }): Promise<WorkspaceBotMemoryView> {
    return this.mutate({
      botId: params.botId,
      contentMarkdown: params.contentMarkdown,
      action: 'UPDATE',
      actor: params.actor,
      expectedVersion: params.expectedVersion,
      summary: params.summary ?? null,
    });
  }

  async append(params: {
    botId: string;
    addition: string;
    summary?: string | null;
    actor: MemoryActor;
  }): Promise<WorkspaceBotMemoryView> {
    assertWorkspaceWritable(getWorkspaceContext());
    const bot = await this.loadWorkspaceBot(params.botId);
    const current = await WorkspaceBotMemory.findOne({ botId: bot._id }).lean();
    if (!current) {
      throw createBotError(BOT_ERRORS.memoryNotFound);
    }
    const separator = current.contentMarkdown ? '\n\n' : '';
    const nextContent = `${current.contentMarkdown}${separator}${params.addition}`;
    return this.mutate({
      botId: params.botId,
      contentMarkdown: nextContent,
      action: 'APPEND',
      actor: params.actor,
      expectedVersion: current.version,
      summary: params.summary ?? null,
    });
  }

  async revert(params: {
    botId: string;
    targetVersion: number;
    actor: MemoryActor;
  }): Promise<WorkspaceBotMemoryView> {
    assertWorkspaceWritable(getWorkspaceContext());
    await this.loadWorkspaceBot(params.botId);
    if (!Number.isInteger(params.targetVersion) || params.targetVersion < 1) {
      throw createBotError(BOT_ERRORS.memoryVersionNotFound);
    }
    const targetEvent = await WorkspaceBotMemoryEvent.findOne({
      botId: new mongoose.Types.ObjectId(params.botId),
      version: params.targetVersion,
    }).lean();
    if (!targetEvent) {
      throw createBotError(BOT_ERRORS.memoryVersionNotFound);
    }
    return this.mutate({
      botId: params.botId,
      contentMarkdown: targetEvent.contentMarkdown ?? '',
      action: 'REVERT',
      actor: params.actor,
      summary: `回滚到版本 v${params.targetVersion}`,
    });
  }

  async distillApply(params: {
    botId: string;
    contentMarkdown: string;
    expectedVersion?: number | null;
    actor: MemoryActor;
    summary?: string | null;
    sourceSessionId: string;
  }): Promise<WorkspaceBotMemoryView> {
    return this.mutate({
      botId: params.botId,
      contentMarkdown: params.contentMarkdown,
      action: 'DISTILL',
      actor: params.actor,
      expectedVersion: params.expectedVersion,
      summary: params.summary ?? null,
      sourceSessionId: params.sourceSessionId,
    });
  }

  async deleteByBot(botId: string): Promise<void> {
    if (!mongoose.isValidObjectId(botId)) return;
    const objId = new mongoose.Types.ObjectId(botId);
    await Promise.all([
      WorkspaceBotMemory.deleteMany({ botId: objId }),
      WorkspaceBotMemoryEvent.deleteMany({ botId: objId }),
    ]);
  }
}

export const workspaceBotMemoryService = new WorkspaceBotMemoryService();
