import mongoose from 'mongoose';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  Bot,
  BOT_AVATAR_MAX,
  BOT_DESCRIPTION_MAX,
  BOT_FILE_MAX_BYTES,
  BOT_NAME_MAX,
  BOT_SLUG_REGEX,
  BOT_SOUL_MAX,
  type BotRuntimeMode,
  type BotScope,
} from '../../models/bot.js';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { CloudHost } from '../../models/cloud-host.js';
import { Session, normalizeSessionRuntimeKind } from '../../models/session.js';
import { publish } from '../../middleware/publish.js';
import { billingClient } from '../billing-client.js';
import { cloudWorkloadReader } from '../cloud-workload-reader.js';
import {
  actorFilter,
  assertWorkspaceWritable,
  getWorkspaceContext,
} from '../workspace-context.js';
import { BOT_ERRORS, createBotError } from './bot-errors.js';
import { normalizeAndValidateBotToolGroups } from './bot-tool-groups.js';
import { assertBotModelVisible } from './bot-model-resolver.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
import { runWithSessionStoreContext } from './session-store-context.js';
import { imChannelBindingService } from '../im/im-channel-binding-service.js';

const log = rootLogger.child({ component: 'bot' });

export interface ProjectBotFileWritePort {
  writeInitialFiles(params: {
    userId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    soulMarkdown: string;
  }): Promise<{ soulSha256?: string; memorySha256?: string }>;
  writeSoulFile(params: {
    userId: string;
    controllerId: string;
    workingDirectoryId: string;
    workingDirectoryPath: string;
    slug: string;
    soulMarkdown: string;
  }): Promise<{ soulSha256?: string }>;
}

export interface BotView {
  id: string;
  workspaceId: string;
  scope: BotScope;
  slug: string;
  name: string;
  description: string;
  avatar: string | null;
  soulMarkdown: string;
  soulMarkdownCache: string | null;
  soulSyncedAt: string | null;
  memoryMarkdownCache: string | null;
  memorySyncedAt: string | null;
  runtimeMode: BotRuntimeMode;
  controllerId: string | null;
  workingDirectoryId: string | null;
  controllerName: string | null;
  workingDirectoryName: string | null;
  controllerOnline: boolean | null;
  defaultHarnessKey: string | null;
  defaultModelId: string | null;
  defaultModeId: string | null;
  enabledToolGroups: string[];
  autoDistillMemory: boolean;
  autoWakeCloudHost: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBotInput {
  scope: BotScope;
  slug: string;
  name: string;
  description?: string | null;
  avatar?: string | null;
  soulMarkdown?: string | null;
  runtimeMode?: BotRuntimeMode | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
  defaultHarnessKey?: string | null;
  defaultModelId?: string | null;
  defaultModeId?: string | null;
  enabledToolGroups?: readonly string[] | null;
  autoDistillMemory?: boolean | null;
  autoWakeCloudHost?: boolean | null;
  repoWriteAcknowledged?: boolean | null;
}

export interface UpdateBotInput {
  name?: string | null;
  description?: string | null;
  avatar?: string | null;
  soulMarkdown?: string | null;
  runtimeMode?: BotRuntimeMode | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
  defaultHarnessKey?: string | null;
  defaultModelId?: string | null;
  defaultModeId?: string | null;
  enabledToolGroups?: readonly string[] | null;
  autoDistillMemory?: boolean | null;
  autoWakeCloudHost?: boolean | null;
  repoWriteAcknowledged?: boolean | null;
}

function toIso(date: unknown): string {
  if (date instanceof Date) return date.toISOString();
  if (typeof date === 'string') return date;
  return new Date().toISOString();
}

function validateSlug(slug: string): string {
  const trimmed = String(slug ?? '').trim();
  if (!BOT_SLUG_REGEX.test(trimmed)) {
    throw createBotError(BOT_ERRORS.invalidSlug);
  }
  return trimmed;
}

function validateName(name: string): string {
  const trimmed = String(name ?? '').trim();
  if (!trimmed || trimmed.length > BOT_NAME_MAX) {
    throw createBotError(BOT_ERRORS.invalidName);
  }
  return trimmed;
}

function validateDescription(description?: string | null): string {
  if (description == null) return '';
  const value = String(description);
  if (value.length > BOT_DESCRIPTION_MAX) {
    throw createBotError(BOT_ERRORS.invalidDescription);
  }
  return value;
}

function validateAvatar(avatar?: string | null): string | null {
  if (avatar == null) return null;
  const trimmed = String(avatar).trim();
  if (!trimmed) return null;
  if (trimmed.length > BOT_AVATAR_MAX) {
    throw createBotError(BOT_ERRORS.invalidAvatar);
  }
  const isHttp = /^https?:\/\/.+/i.test(trimmed);
  const isPreset = /^preset:[a-z0-9][a-z0-9_-]{0,63}$/i.test(trimmed);
  if (!isHttp && !isPreset) {
    throw createBotError(BOT_ERRORS.invalidAvatar);
  }
  return trimmed;
}

function validateSoul(soul?: string | null, checkByteLimit = false): string {
  if (soul == null) return '';
  const value = String(soul);
  if (value.length > BOT_SOUL_MAX) {
    throw createBotError(BOT_ERRORS.invalidSoul);
  }
  if (checkByteLimit && Buffer.byteLength(value, 'utf-8') > BOT_FILE_MAX_BYTES) {
    throw createBotError(BOT_ERRORS.memoryContentTooLarge);
  }
  return value;
}

export class BotService {
  private filePort: ProjectBotFileWritePort | null = null;

  setProjectFilePort(port: ProjectBotFileWritePort | null): void {
    this.filePort = port;
  }

  private requireContext(userId: string) {
    const ctx = getWorkspaceContext();
    if (!ctx) {
      throw createBotError(BOT_ERRORS.workspaceNotFound);
    }
    return { ctx, userId };
  }

  private async validateHarnessKey(tenantId: string, key?: string | null): Promise<string | null> {
    if (key == null) return null;
    const trimmed = String(key).trim();
    if (!trimmed) return null;
    try {
      const workloads = await cloudWorkloadReader.listHarnessWorkloads(tenantId);
      const match = workloads.some((w) => w.harnessKey === trimmed);
      if (!match) {
        throw createBotError(`harness not available: ${trimmed}`);
      }
      return trimmed;
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('harness not available: ')) {
        throw err;
      }
      throw createBotError(`harness not available: ${trimmed}`);
    }
  }

  private async validateBinding(
    userId: string,
    controllerId?: string | null,
    workingDirectoryId?: string | null,
    requireOnlineForProject = false,
  ): Promise<{
    controllerId: mongoose.Types.ObjectId;
    workingDirectoryId: mongoose.Types.ObjectId;
    controllerName: string;
    controllerType: string;
    controllerStatus: string;
    workingDirectoryName: string;
    workingDirectoryPath: string;
  }> {
    if (!controllerId || !mongoose.isValidObjectId(controllerId)) {
      throw createBotError(BOT_ERRORS.controllerNotFound);
    }
    if (!workingDirectoryId || !mongoose.isValidObjectId(workingDirectoryId)) {
      throw createBotError(BOT_ERRORS.workingDirectoryNotFound);
    }
    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller) {
      throw createBotError(BOT_ERRORS.controllerNotFound);
    }
    const wd = await WorkingDirectory.findOne({
      _id: workingDirectoryId,
      controllerId: controller._id,
    }).lean();
    if (!wd) {
      throw createBotError(BOT_ERRORS.workingDirectoryNotFound);
    }

    if (requireOnlineForProject) {
      if (controller.status !== 'online') {
        throw createBotError(BOT_ERRORS.controllerOffline);
      }
      if (controller.type === 'cloud') {
        const host = await CloudHost.findOne({
          controllerId: controller._id,
          deletedAt: null,
        })
          .select('status')
          .lean();
        if (!host || host.status !== 'RUNNING') {
          throw createBotError(BOT_ERRORS.controllerOffline);
        }
      }
    }

    return {
      controllerId: controller._id as mongoose.Types.ObjectId,
      workingDirectoryId: wd._id as mongoose.Types.ObjectId,
      controllerName: controller.name,
      controllerType: controller.type ?? 'local',
      controllerStatus: controller.status ?? 'offline',
      workingDirectoryName: wd.name,
      workingDirectoryPath: wd.path,
    };
  }

  async deriveBindingsMap(bots: ReadonlyArray<{ controllerId?: unknown; workingDirectoryId?: unknown }>) {
    const controllerIds = new Set<string>();
    const wdIds = new Set<string>();
    for (const bot of bots) {
      if (bot.controllerId && mongoose.isValidObjectId(String(bot.controllerId))) {
        controllerIds.add(String(bot.controllerId));
      }
      if (bot.workingDirectoryId && mongoose.isValidObjectId(String(bot.workingDirectoryId))) {
        wdIds.add(String(bot.workingDirectoryId));
      }
    }

    const [controllers, wds] = await Promise.all([
      controllerIds.size > 0
        ? Controller.find({ _id: { $in: Array.from(controllerIds) } })
            .select('_id name status type')
            .lean()
        : Promise.resolve([]),
      wdIds.size > 0
        ? WorkingDirectory.find({ _id: { $in: Array.from(wdIds) } })
            .select('_id name path')
            .lean()
        : Promise.resolve([]),
    ]);

    const controllerById = new Map(controllers.map((c) => [String(c._id), c]));
    const wdById = new Map(wds.map((w) => [String(w._id), w]));
    return { controllerById, wdById };
  }

  toView(
    doc: Record<string, unknown>,
    derived?: {
      controllerName?: string | null;
      workingDirectoryName?: string | null;
      controllerOnline?: boolean | null;
    },
  ): BotView {
    const scope = doc.scope as BotScope;
    const soulMarkdown =
      scope === 'PROJECT'
        ? String(doc.soulMarkdownCache ?? '')
        : String(doc.soulMarkdown ?? '');
    return {
      id: String(doc._id),
      workspaceId: String(doc.workspaceId),
      scope,
      slug: String(doc.slug),
      name: String(doc.name),
      description: String(doc.description ?? ''),
      avatar: doc.avatar ? String(doc.avatar) : null,
      soulMarkdown,
      soulMarkdownCache: doc.soulMarkdownCache != null ? String(doc.soulMarkdownCache) : null,
      soulSyncedAt: doc.soulSyncedAt ? toIso(doc.soulSyncedAt) : null,
      memoryMarkdownCache: doc.memoryMarkdownCache != null ? String(doc.memoryMarkdownCache) : null,
      memorySyncedAt: doc.memorySyncedAt ? toIso(doc.memorySyncedAt) : null,
      runtimeMode: doc.runtimeMode as BotRuntimeMode,
      controllerId: doc.controllerId ? String(doc.controllerId) : null,
      workingDirectoryId: doc.workingDirectoryId ? String(doc.workingDirectoryId) : null,
      controllerName: derived?.controllerName ?? null,
      workingDirectoryName: derived?.workingDirectoryName ?? null,
      controllerOnline: derived?.controllerOnline ?? null,
      defaultHarnessKey: doc.defaultHarnessKey ? String(doc.defaultHarnessKey) : null,
      defaultModelId: doc.defaultModelId ? String(doc.defaultModelId) : null,
      defaultModeId: doc.defaultModeId ? String(doc.defaultModeId) : null,
      enabledToolGroups: Array.isArray(doc.enabledToolGroups) ? doc.enabledToolGroups.map(String) : [],
      autoDistillMemory: Boolean(doc.autoDistillMemory),
      autoWakeCloudHost: Boolean(doc.autoWakeCloudHost),
      createdAt: toIso(doc.createdAt),
      updatedAt: toIso(doc.updatedAt),
    };
  }

  /**
   * QuickJump 轻量投影：仅元信息字段，不加载 soulMarkdown / memoryMarkdownCache，
   * 不触发 deriveBindingsMap；复用 requireContext + workspace-scope 可见性（硬删除无 deletedAt）。
   */
  async listForQuickJump(userId: string): Promise<Array<{
    id: string;
    name: string;
    slug: string;
    description: string;
    scope: BotScope;
    runtimeMode: BotRuntimeMode;
    updatedAt: string;
  }>> {
    const { ctx } = this.requireContext(userId);
    const docs = (await Bot.find({ tenantId: new mongoose.Types.ObjectId(ctx.tenantId) })
      .select('_id name slug description scope runtimeMode updatedAt')
      .sort({ updatedAt: -1, _id: 1 })
      .lean()) as unknown as Array<Record<string, unknown>>;
    return docs.map((doc) => ({
      id: String(doc._id),
      name: String(doc.name ?? ''),
      slug: String(doc.slug ?? ''),
      description: typeof doc.description === 'string' ? doc.description : '',
      scope: doc.scope as BotScope,
      runtimeMode: doc.runtimeMode as BotRuntimeMode,
      updatedAt: toIso(doc.updatedAt),
    }));
  }

  async list(userId: string, filters?: { scope?: BotScope | null; workingDirectoryId?: string | null }): Promise<BotView[]> {
    this.requireContext(userId);
    const query: Record<string, unknown> = {};
    if (filters?.scope) query.scope = filters.scope;
    if (filters?.workingDirectoryId) {
      if (!mongoose.isValidObjectId(filters.workingDirectoryId)) return [];
      query.workingDirectoryId = new mongoose.Types.ObjectId(filters.workingDirectoryId);
    }
    const docs = await Bot.find(query).sort({ updatedAt: -1, _id: -1 }).lean();
    const { controllerById, wdById } = await this.deriveBindingsMap(docs);
    return docs.map((doc) => {
      const c = doc.controllerId ? controllerById.get(String(doc.controllerId)) : undefined;
      const w = doc.workingDirectoryId ? wdById.get(String(doc.workingDirectoryId)) : undefined;
      return this.toView(doc as unknown as Record<string, unknown>, {
        controllerName: c?.name ?? null,
        workingDirectoryName: w?.name ?? null,
        controllerOnline: c ? c.status === 'online' : null,
      });
    });
  }

  async findById(userId: string, id: string): Promise<BotView | null> {
    this.requireContext(userId);
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = await Bot.findById(id).lean();
    if (!doc) return null;
    const { controllerById, wdById } = await this.deriveBindingsMap([doc]);
    const c = doc.controllerId ? controllerById.get(String(doc.controllerId)) : undefined;
    const w = doc.workingDirectoryId ? wdById.get(String(doc.workingDirectoryId)) : undefined;
    return this.toView(doc as unknown as Record<string, unknown>, {
      controllerName: c?.name ?? null,
      workingDirectoryName: w?.name ?? null,
      controllerOnline: c ? c.status === 'online' : null,
    });
  }

  async create(userId: string, actorName: string, input: CreateBotInput): Promise<BotView> {
    const { ctx } = this.requireContext(userId);
    assertWorkspaceWritable(ctx);

    const scope = input.scope;
    const slug = validateSlug(input.slug);
    const name = validateName(input.name);
    const description = validateDescription(input.description);
    const avatar = validateAvatar(input.avatar);
    const runtimeMode: BotRuntimeMode = input.runtimeMode ?? (scope === 'PROJECT' ? 'CONTROLLER' : 'HOSTED');

    if (scope === 'PROJECT') {
      if (!input.repoWriteAcknowledged) {
        throw createBotError(BOT_ERRORS.repoWriteConfirmRequired);
      }
      if (runtimeMode !== 'CONTROLLER' || !input.controllerId || !input.workingDirectoryId) {
        throw createBotError(BOT_ERRORS.projectRequiresBinding);
      }
    } else {
      if (runtimeMode === 'HOSTED' && (input.controllerId || input.workingDirectoryId)) {
        throw createBotError(BOT_ERRORS.workspaceHostedMustNotBind);
      }
      if (runtimeMode === 'CONTROLLER' && (!input.controllerId || !input.workingDirectoryId)) {
        throw createBotError(BOT_ERRORS.workspaceControllerRequiresBinding);
      }
    }

    const soulMarkdown = validateSoul(input.soulMarkdown, scope === 'PROJECT');
    const enabledToolGroups = normalizeAndValidateBotToolGroups(scope, runtimeMode, input.enabledToolGroups);

    const existing = await Bot.findOne({ workspaceId: ctx.id, slug }).select('_id').lean();
    if (existing) {
      throw createBotError(BOT_ERRORS.slugExists);
    }

    let defaultModelId: mongoose.Types.ObjectId | null = null;
    if (input.defaultModelId) {
      const model = await assertBotModelVisible(input.defaultModelId);
      defaultModelId = new mongoose.Types.ObjectId(model.id);
    }

    const defaultHarnessKey = runtimeMode === 'CONTROLLER'
      ? await this.validateHarnessKey(ctx.tenantId, input.defaultHarnessKey)
      : null;

    let binding: Awaited<ReturnType<BotService['validateBinding']>> | null = null;
    if (runtimeMode === 'CONTROLLER') {
      binding = await this.validateBinding(
        userId,
        input.controllerId,
        input.workingDirectoryId,
        scope === 'PROJECT',
      );
    }

    const now = new Date();
    if (scope === 'PROJECT' && binding) {
      if (!this.filePort) {
        throw createBotError(BOT_ERRORS.controllerOffline);
      }
      await this.filePort.writeInitialFiles({
        userId,
        controllerId: String(binding.controllerId),
        workingDirectoryId: String(binding.workingDirectoryId),
        workingDirectoryPath: binding.workingDirectoryPath,
        slug,
        soulMarkdown,
      });
      log.info({ scope, slug, workspaceId: ctx.id, userId, action: 'confirmed' }, 'bot.project_confirmation');
    }

    let created;
    try {
      created = await Bot.create({
        userId: new mongoose.Types.ObjectId(userId),
        tenantId: new mongoose.Types.ObjectId(ctx.tenantId),
        workspaceId: new mongoose.Types.ObjectId(ctx.id),
        scope,
        slug,
        name,
        description,
        avatar,
        soulMarkdown: scope === 'WORKSPACE' ? soulMarkdown : '',
        soulMarkdownCache: scope === 'PROJECT' ? soulMarkdown : null,
        soulSyncedAt: scope === 'PROJECT' ? now : null,
        memoryMarkdownCache: scope === 'PROJECT' ? '' : null,
        memorySyncedAt: scope === 'PROJECT' ? now : null,
        runtimeMode,
        controllerId: binding?.controllerId ?? null,
        workingDirectoryId: binding?.workingDirectoryId ?? null,
        defaultHarnessKey,
        defaultModelId,
        defaultModeId: input.defaultModeId ?? null,
        enabledToolGroups,
        autoDistillMemory: Boolean(input.autoDistillMemory),
        autoWakeCloudHost: scope === 'PROJECT' ? Boolean(input.autoWakeCloudHost) : false,
        repoWriteConfirmedAt: scope === 'PROJECT' ? now : null,
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw createBotError(BOT_ERRORS.slugExists);
      }
      throw err;
    }

    if (scope === 'WORKSPACE') {
      try {
        await workspaceBotMemoryService.ensureInitialMemory(created, { id: userId, name: actorName });
      } catch (err) {
        await Bot.deleteOne({ _id: created._id }).catch(() => undefined);
        throw err;
      }
    }

    log.info({ botId: String(created._id), scope, workspaceId: ctx.id, userId }, 'bot.created');
    return this.toView(created.toObject() as unknown as Record<string, unknown>, {
      controllerName: binding?.controllerName ?? null,
      workingDirectoryName: binding?.workingDirectoryName ?? null,
      controllerOnline: binding ? binding.controllerStatus === 'online' : null,
    });
  }

  async update(userId: string, id: string, input: UpdateBotInput): Promise<BotView> {
    const { ctx } = this.requireContext(userId);
    assertWorkspaceWritable(ctx);

    if (!mongoose.isValidObjectId(id)) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }
    const current = await Bot.findById(id).lean();
    if (!current) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }

    const scope = current.scope as BotScope;
    const nextRuntimeMode: BotRuntimeMode = input.runtimeMode ?? (current.runtimeMode as BotRuntimeMode);

    if (scope === 'PROJECT' && input.runtimeMode && input.runtimeMode !== 'CONTROLLER') {
      throw createBotError(BOT_ERRORS.projectRequiresBinding);
    }

    const bindingChanged =
      (input.controllerId !== undefined && String(input.controllerId ?? '') !== String(current.controllerId ?? '')) ||
      (input.workingDirectoryId !== undefined && String(input.workingDirectoryId ?? '') !== String(current.workingDirectoryId ?? ''));
    const soulChanged = input.soulMarkdown !== undefined;
    const runtimeChanged = input.runtimeMode !== undefined && input.runtimeMode !== current.runtimeMode;

    if (scope === 'PROJECT' && (bindingChanged || soulChanged || runtimeChanged)) {
      if (!input.repoWriteAcknowledged) {
        throw createBotError(BOT_ERRORS.repoWriteConfirmRequired);
      }
    }

    const switchingToHosted = scope === 'WORKSPACE' && nextRuntimeMode === 'HOSTED';
    const nextControllerId =
      input.controllerId !== undefined
        ? input.controllerId
        : switchingToHosted
          ? null
          : current.controllerId
            ? String(current.controllerId)
            : null;
    const nextWorkingDirectoryId =
      input.workingDirectoryId !== undefined
        ? input.workingDirectoryId
        : switchingToHosted
          ? null
          : current.workingDirectoryId
            ? String(current.workingDirectoryId)
            : null;

    if (scope === 'PROJECT') {
      if (nextRuntimeMode !== 'CONTROLLER' || !nextControllerId || !nextWorkingDirectoryId) {
        throw createBotError(BOT_ERRORS.projectRequiresBinding);
      }
    } else if (nextRuntimeMode === 'HOSTED' && (nextControllerId || nextWorkingDirectoryId)) {
      throw createBotError(BOT_ERRORS.workspaceHostedMustNotBind);
    } else if (nextRuntimeMode === 'CONTROLLER' && (!nextControllerId || !nextWorkingDirectoryId)) {
      throw createBotError(BOT_ERRORS.workspaceControllerRequiresBinding);
    }

    const updateSet: Record<string, unknown> = { runtimeMode: nextRuntimeMode };
    if (input.name !== undefined && input.name !== null) updateSet.name = validateName(input.name);
    if (input.description !== undefined) updateSet.description = validateDescription(input.description);
    if (input.avatar !== undefined) updateSet.avatar = validateAvatar(input.avatar);
    if (input.autoDistillMemory !== undefined && input.autoDistillMemory !== null) {
      updateSet.autoDistillMemory = Boolean(input.autoDistillMemory);
    }
    if (input.autoWakeCloudHost !== undefined && input.autoWakeCloudHost !== null) {
      updateSet.autoWakeCloudHost = scope === 'PROJECT' ? Boolean(input.autoWakeCloudHost) : false;
    }
    if (input.defaultModeId !== undefined) {
      updateSet.defaultModeId = input.defaultModeId ?? null;
    }

    if (input.defaultModelId !== undefined) {
      if (input.defaultModelId === null) {
        updateSet.defaultModelId = null;
      } else {
        const model = await assertBotModelVisible(input.defaultModelId);
        updateSet.defaultModelId = new mongoose.Types.ObjectId(model.id);
      }
    }

    if (input.defaultHarnessKey !== undefined) {
      updateSet.defaultHarnessKey = nextRuntimeMode === 'CONTROLLER'
        ? await this.validateHarnessKey(ctx.tenantId, input.defaultHarnessKey)
        : null;
    } else if (switchingToHosted) {
      updateSet.defaultHarnessKey = null;
    }

    if (input.enabledToolGroups !== undefined || runtimeChanged) {
      updateSet.enabledToolGroups = normalizeAndValidateBotToolGroups(
        scope,
        nextRuntimeMode,
        input.enabledToolGroups ?? current.enabledToolGroups,
      );
    }

    const nextSoul = soulChanged
      ? validateSoul(input.soulMarkdown, scope === 'PROJECT')
      : (scope === 'PROJECT' ? String(current.soulMarkdownCache ?? '') : String(current.soulMarkdown ?? ''));

    let binding: Awaited<ReturnType<BotService['validateBinding']>> | null = null;
    if (nextRuntimeMode === 'CONTROLLER') {
      const requireOnline = scope === 'PROJECT' && (bindingChanged || soulChanged || runtimeChanged);
      binding = await this.validateBinding(userId, nextControllerId, nextWorkingDirectoryId, requireOnline);
      updateSet.controllerId = binding.controllerId;
      updateSet.workingDirectoryId = binding.workingDirectoryId;
    } else {
      updateSet.controllerId = null;
      updateSet.workingDirectoryId = null;
    }

    const now = new Date();
    if (scope === 'PROJECT' && binding && (bindingChanged || soulChanged || runtimeChanged)) {
      if (!this.filePort) {
        throw createBotError(BOT_ERRORS.controllerOffline);
      }
      if (bindingChanged) {
        await this.filePort.writeInitialFiles({
          userId,
          controllerId: String(binding.controllerId),
          workingDirectoryId: String(binding.workingDirectoryId),
          workingDirectoryPath: binding.workingDirectoryPath,
          slug: current.slug,
          soulMarkdown: nextSoul,
        });
        updateSet.memoryMarkdownCache = '';
        updateSet.memorySyncedAt = now;
      } else if (soulChanged) {
        await this.filePort.writeSoulFile({
          userId,
          controllerId: String(binding.controllerId),
          workingDirectoryId: String(binding.workingDirectoryId),
          workingDirectoryPath: binding.workingDirectoryPath,
          slug: current.slug,
          soulMarkdown: nextSoul,
        });
      }
      updateSet.soulMarkdownCache = nextSoul;
      updateSet.soulSyncedAt = now;
      updateSet.repoWriteConfirmedAt = now;
      log.info({ botId: id, scope, slug: current.slug, workspaceId: ctx.id, userId, action: 'update_confirmed' }, 'bot.project_confirmation');
    } else if (scope === 'WORKSPACE' && soulChanged) {
      updateSet.soulMarkdown = nextSoul;
    }

    const updated = await Bot.findOneAndUpdate(
      { _id: id },
      { $set: updateSet },
      { returnDocument: 'after', lean: true },
    );
    if (!updated) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }

    const { controllerById, wdById } = await this.deriveBindingsMap([updated]);
    const c = updated.controllerId ? controllerById.get(String(updated.controllerId)) : undefined;
    const w = updated.workingDirectoryId ? wdById.get(String(updated.workingDirectoryId)) : undefined;

    log.info({ botId: id, scope, workspaceId: ctx.id, userId }, 'bot.updated');
    return this.toView(updated as unknown as Record<string, unknown>, {
      controllerName: c?.name ?? null,
      workingDirectoryName: w?.name ?? null,
      controllerOnline: c ? c.status === 'online' : null,
    });
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const { ctx } = this.requireContext(userId);
    assertWorkspaceWritable(ctx);

    if (!mongoose.isValidObjectId(id)) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }
    const current = await Bot.findById(id).lean();
    if (!current) {
      throw createBotError(BOT_ERRORS.botNotFound);
    }

    // 结束所有未结束的该 Bot 会话（保留历史只读；项目 Bot 不删除仓库文件）
    const now = new Date();
    const activeSessions = await runWithSessionStoreContext(ctx.id, async () => {
      const docs = await Session.find({ botId: current._id, status: { $ne: 'ended' } })
        .select('_id runtimeKind')
        .lean();
      if (docs.length > 0) {
        await Session.updateMany(
          { _id: { $in: docs.map((d) => d._id) }, status: { $ne: 'ended' } },
          { $set: { status: 'ended', endedAt: now } },
        );
      }
      return docs;
    });

    if (activeSessions.length > 0) {
      let hostedCancel: ((sid: string) => Promise<void>) | null = null;
      if (activeSessions.some((d) => normalizeSessionRuntimeKind(d.runtimeKind) === 'HOSTED_TOOL_LOOP')) {
        const mod = await import('./hosted-runner.js');
        hostedCancel = (sid) => mod.hostedRunner.publishCancel(sid);
      }
      await Promise.allSettled(
        activeSessions.map(async (s) => {
          const sid = String(s._id);
          if (hostedCancel && normalizeSessionRuntimeKind(s.runtimeKind) === 'HOSTED_TOOL_LOOP') {
            await hostedCancel(sid).catch(() => undefined);
          }
          await publish('session:status', {
            sessionId: sid,
            status: 'ended',
            statusSeq: Date.now(),
          }).catch(() => undefined);
          await billingClient.revokeApiKeysBySession(sid).catch(() => undefined);
        }),
      );
    }

    if (current.scope === 'WORKSPACE') {
      await workspaceBotMemoryService.deleteByBot(id);
    }

    // IM 频道绑定硬删除 + 会话映射置 CLOSED（历史会话保留只读）
    await imChannelBindingService.deleteByBotCascade(id);

    const deleted = await Bot.deleteOne({ _id: current._id });
    log.info({ botId: id, scope: current.scope, workspaceId: ctx.id, userId }, 'bot.deleted');
    return deleted.deletedCount > 0;
  }
}

export const botService = new BotService();
