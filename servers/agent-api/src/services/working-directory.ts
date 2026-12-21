import mongoose from 'mongoose';
import { createHash } from 'crypto';
import { WorkingDirectory } from '../models/working-directory.js';
import { Controller } from '../models/controller.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from './workspace-context.js';
import { controllerService } from './controller.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger } from '../observability/logger.js';
import { sessionService } from './session.js';
import {
  LEGACY_WORKING_DIRECTORY_COLLECTION,
  WORKING_DIRECTORY_COLLECTION,
  deleteWorkingDirectoryRows,
  legacyFindWorkingDirectories,
  mirrorLegacyWorkingDirectoryToCanonical,
  mirrorWorkingDirectoryToLegacy,
  normalizeObjectIdQuery,
} from './working-directory-compat.js';

const MAX_WORKING_DIRECTORIES = 10;

/** 旧集合镜像：仅在真实 Mongo 连接就绪时执行（单测 mock 场景自动跳过）。 */
function legacyCollectionReady(): boolean {
  return mongoose.connection.readyState === 1;
}

function legacyCol() {
  return mongoose.connection.collection(LEGACY_WORKING_DIRECTORY_COLLECTION);
}

function canonicalCol() {
  return mongoose.connection.collection(WORKING_DIRECTORY_COLLECTION);
}

async function mirrorToLegacy(doc: Record<string, unknown>): Promise<void> {
  if (!legacyCollectionReady()) return;
  try {
    await mirrorWorkingDirectoryToLegacy(doc);
  } catch (err) {
    logger.warn({ err }, 'mirror working directory to legacy collection failed');
  }
}

async function mirrorToCanonical(doc: Record<string, unknown>): Promise<void> {
  if (!legacyCollectionReady()) return;
  try {
    await mirrorLegacyWorkingDirectoryToCanonical(doc);
  } catch (err) {
    logger.warn({ err }, 'mirror working directory to canonical collection failed');
  }
}

async function legacyFind(filter: Record<string, unknown>, sort?: Record<string, 1 | -1>): Promise<Record<string, unknown>[]> {
  if (!legacyCollectionReady()) return [];
  try {
    const cursor = legacyCol().find(normalizeObjectIdQuery(filter) as never);
    if (sort) cursor.sort(sort);
    return (await cursor.toArray()) as unknown as Record<string, unknown>[];
  } catch {
    return [];
  }
}

async function legacyFindOne(query: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (!legacyCollectionReady()) return null;
  try {
    return (await legacyCol().findOne(normalizeObjectIdQuery(query) as never)) as unknown as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

export class WorkingDirectoryService {
  private async isControllerVisible(controllerId: string, userId: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(controllerId)) return false;
    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    return Boolean(controller);
  }

  /**
   * 工作目录（WorkingDirectory，原 ControllerWorkspace）是控制器的从属资源：
   * 请求工作区上下文存在时可见性跟随控制器（同工作区成员共享），而不是创建者 userId；
   * 无上下文（引擎/内部/测试）沿用一期 userId 归属口径。
   */
  private async findVisibleDirectory(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    if (!getWorkspaceContext()) {
      const query = { _id: id, userId };
      const found = (await WorkingDirectory.findOne(query).lean()) as Record<string, unknown> | null;
      if (found) return found;
      return legacyFindOne(query);
    }
    if (!mongoose.isValidObjectId(id)) return null;
    let directory = (await WorkingDirectory.findById(id).lean()) as Record<string, unknown> | null;
    if (!directory) directory = await legacyFindOne({ _id: new mongoose.Types.ObjectId(id) });
    if (!directory) return null;
    const visible = await this.isControllerVisible(String(directory.controllerId), userId);
    return visible ? directory : null;
  }

  /** 当前用户可见的工作目录（读口径按控制器 online 过滤，数据不删除）。 */
  async findAllByUser(userId: string): Promise<Record<string, unknown>[]> {
    const availableControllerIds = (await controllerService.findAllByUser(userId))
      .filter((controller) => controller.status === 'online')
      .map((controller) => new mongoose.Types.ObjectId(String(controller.id)));
    if (availableControllerIds.length === 0) return [];
    const filter = getWorkspaceContext()
      ? { controllerId: { $in: availableControllerIds } }
      : { userId, controllerId: { $in: availableControllerIds } };
    const canonical = (await WorkingDirectory.find(filter).sort({ name: 1 }).lean()) as unknown as Record<string, unknown>[];
    const legacy = await legacyFind(filter, { name: 1 });
    const merged = this.mergeById(canonical, legacy);
    return merged.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''))).map((doc) => this.mapWorkingDirectory(doc));
  }

  async findAllByController(controllerId: string, userId: string): Promise<Record<string, unknown>[]> {
    if (getWorkspaceContext() && !(await this.isControllerVisible(controllerId, userId))) {
      return [];
    }
    const filter = getWorkspaceContext() ? { controllerId } : { controllerId, userId };
    const canonical = (await WorkingDirectory.find(filter).sort({ name: 1 }).lean()) as unknown as Record<string, unknown>[];
    const legacy = await legacyFind(filter, { name: 1 });
    return this.mergeById(canonical, legacy)
      .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))
      .map((doc) => this.mapWorkingDirectory(doc));
  }

  async findById(id: string, userId: string): Promise<Record<string, unknown> | null> {
    const directory = await this.findVisibleDirectory(id, userId);
    if (!directory) return null;
    return this.mapWorkingDirectory(directory);
  }

  /** 请求级批量读取工作目录（Loader 单源）。 */
  async findByIdsVisible(
    ids: string[],
    userId: string,
  ): Promise<Map<string, Record<string, unknown>>> {
    const validIds = [...new Set(ids.filter((id) => mongoose.isValidObjectId(id)))];
    if (validIds.length === 0) return new Map();

    const hasContext = Boolean(getWorkspaceContext());
    const baseQuery: Record<string, unknown> = {
      _id: { $in: validIds.map((id) => new mongoose.Types.ObjectId(id)) },
      ...(hasContext ? {} : { userId }),
    };
    const canonical = (await WorkingDirectory.find({
      _id: { $in: validIds },
      ...(hasContext ? {} : { userId }),
    }).lean()) as unknown as Record<string, unknown>[];
    const legacy = await legacyFindWorkingDirectories(baseQuery);
    const merged = this.mergeById(canonical, legacy);

    if (!hasContext) {
      const result = new Map<string, Record<string, unknown>>();
      for (const directory of merged) {
        const mapped = this.mapWorkingDirectory(directory);
        result.set(String(mapped.id), mapped);
      }
      return result;
    }

    const controllerIds = [...new Set(merged.map((directory) => String(directory.controllerId)))];
    const visibleControllers = await controllerService.findByIds(controllerIds, userId);
    const result = new Map<string, Record<string, unknown>>();
    for (const directory of merged) {
      if (!visibleControllers.has(String(directory.controllerId))) continue;
      const mapped = this.mapWorkingDirectory(directory);
      result.set(String(mapped.id), mapped);
    }
    return result;
  }

  /**
   * 请求级 loader 批量读取工作目录视图（canonical 优先、旧集合 `controllerworkspaces` 兼容合并）。
   * 归属/可见性校验由调用方按 host 上下文执行，与历史 `CloudHost.defaultWorkingDirectory` 口径一致。
   */
  async findByIdsForLoader(ids: string[]): Promise<Map<string, Record<string, unknown>>> {
    const validIds = [...new Set(ids.filter((id) => mongoose.isValidObjectId(id)))];
    if (validIds.length === 0) return new Map();
    const objectIds = validIds.map((id) => new mongoose.Types.ObjectId(id));
    const canonical = (await WorkingDirectory.find({ _id: { $in: objectIds } }).lean()) as unknown as Record<string, unknown>[];
    const legacy = await legacyFindWorkingDirectories({ _id: { $in: objectIds } });
    const merged = this.mergeById(canonical, legacy);
    const result = new Map<string, Record<string, unknown>>();
    for (const directory of merged) {
      const mapped = this.mapWorkingDirectory(directory);
      result.set(String(mapped.id), mapped);
    }
    return result;
  }

  async create(controllerId: string, userId: string, path: string): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    const ownership = getWorkspaceContext() ? { controllerId } : { controllerId, userId };
    const count = await WorkingDirectory.countDocuments(ownership);
    let totalCount = count;
    if (legacyCollectionReady()) {
      const legacyRows = await legacyFind(ownership);
      if (legacyRows.length > 0) {
        const canonicalIds = new Set(
          ((await WorkingDirectory.find(ownership).select('_id').lean()) as Array<{ _id: unknown }>).map((row) =>
            String(row._id),
          ),
        );
        totalCount += legacyRows.filter((row) => !canonicalIds.has(String(row._id))).length;
      }
    }
    if (totalCount >= MAX_WORKING_DIRECTORIES) {
      throw new Error('Maximum working directories reached');
    }

    const existing = (await WorkingDirectory.findOne({ ...ownership, path }).lean()) as Record<string, unknown> | null;
    const legacyExisting = existing ? null : await legacyFindOne({ ...ownership, path });
    if (existing || legacyExisting) {
      throw new Error('Working directory already exists');
    }

    const name = path.split('/').filter(Boolean).pop() || path;

    const created = await WorkingDirectory.create({
      userId,
      controllerId,
      name,
      path,
      isEnabled: true,
    });
    const plain = created.toObject() as Record<string, unknown>;
    await mirrorToLegacy(plain);

    return this.mapWorkingDirectory(plain);
  }

  /** 为云容器预置默认工作目录（幂等 upsert，不触发 10 个上限）。 */
  async ensureCloudHostWorkingDirectory(
    controllerId: string,
    userId: string,
    directoryPath: string,
  ): Promise<Record<string, unknown>> {
    return this.ensureWorkingDirectory(controllerId, userId, directoryPath);
  }

  /** 按路径幂等 upsert 工作目录（不触发上限；名称取路径末段）。 */
  async ensureWorkingDirectory(
    controllerId: string,
    userId: string,
    directoryPath: string,
  ): Promise<Record<string, unknown>> {
    const path = directoryPath.trim() || '/home/worker/workspace';
    const name = path.split('/').filter(Boolean).pop() || 'workspace';
    const query = normalizeObjectIdQuery({ controllerId, path });
    const existingCanonical = (await WorkingDirectory.findOne({ controllerId, path }).lean()) as Record<string, unknown> | null;
    const existingLegacy = existingCanonical ? null : await legacyFindOne(query);
    const existing = existingCanonical ?? existingLegacy;
    if (existing) {
      await mirrorToLegacy(existing);
      await mirrorToCanonical(existing);
      return this.mapWorkingDirectory(existing);
    }
    const directory = await WorkingDirectory.findOneAndUpdate(
      { controllerId, path },
      {
        $setOnInsert: {
          userId,
          controllerId,
          name,
          path,
          isEnabled: true,
        },
      },
      { returnDocument: 'after', upsert: true },
    ).lean();
    const plain = directory as Record<string, unknown>;
    await mirrorToLegacy(plain);
    return this.mapWorkingDirectory(plain);
  }

  /** 删除工作目录：先连带归档其下普通会话；归档失败抛错中止删除。 */
  async delete(id: string, userId: string): Promise<boolean> {
    assertWorkspaceWritable(getWorkspaceContext());
    const directory = await this.findVisibleDirectory(id, userId);
    if (!directory) return false;
    await sessionService.archiveByWorkingDirectory(userId, directory as never);
    const result = await WorkingDirectory.findOneAndDelete({
      _id: id,
      ...(getWorkspaceContext() ? {} : { userId }),
    });
    let legacyDeleted = false;
    if (legacyCollectionReady() && mongoose.isValidObjectId(id)) {
      const legacyResult = await legacyCol().deleteOne({ _id: new mongoose.Types.ObjectId(id) });
      legacyDeleted = (legacyResult.deletedCount ?? 0) > 0;
    }
    return !!result || legacyDeleted;
  }

  /** 清空控制器下全部工作目录：逐个连带归档，任一失败中止（不删除任何行）。 */
  async clear(controllerId: string, userId: string): Promise<boolean> {
    assertWorkspaceWritable(getWorkspaceContext());
    if (getWorkspaceContext() && !(await this.isControllerVisible(controllerId, userId))) return false;
    const filter = getWorkspaceContext() ? { controllerId } : { controllerId, userId };
    const canonical = (await WorkingDirectory.find(filter).lean()) as unknown as Record<string, unknown>[];
    const legacy = await legacyFind(filter);
    const directories = this.mergeById(canonical, legacy);
    for (const directory of directories) {
      await sessionService.archiveByWorkingDirectory(userId, directory as never);
    }
    await WorkingDirectory.deleteMany(filter);
    if (legacyCollectionReady()) {
      const mongoFilter: Record<string, unknown> = {};
      if (filter.controllerId) mongoFilter.controllerId = new mongoose.Types.ObjectId(String(filter.controllerId));
      if ((filter as { userId?: string }).userId) mongoFilter.userId = new mongoose.Types.ObjectId(String((filter as { userId?: string }).userId));
      await legacyCol().deleteMany(mongoFilter);
    }
    return true;
  }

  async toggle(id: string, userId: string): Promise<Record<string, unknown> | null> {
    assertWorkspaceWritable(getWorkspaceContext());
    const directory = await this.findVisibleDirectoryDoc(id, userId);
    if (!directory) return null;

    directory.isEnabled = !directory.isEnabled;
    await directory.save();
    await this.syncLegacyUpdate(id, { isEnabled: directory.isEnabled });

    return this.mapWorkingDirectory(directory.toObject());
  }

  async setDefaultBranch(id: string, userId: string, defaultBranch: string): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const directory = await this.findVisibleDirectoryDoc(id, userId);
    if (!directory) {
      throw new Error('Working directory not found');
    }

    directory.defaultBranch = defaultBranch;
    await directory.save();
    await this.syncLegacyUpdate(id, { defaultBranch });

    return this.mapWorkingDirectory(directory.toObject());
  }

  /** 需要 save() 的路径（兼容旧直接文档 mock；旧集合命中时先镜像到新集合）。 */
  private async findVisibleDirectoryDoc(id: string, userId: string) {
    const ensureCanonicalMirror = async (legacy: Record<string, unknown>) => {
      await mirrorToCanonical(legacy);
      return WorkingDirectory.findOne({ _id: id }).exec();
    };
    if (!getWorkspaceContext()) {
      const found = await WorkingDirectory.findOne({ _id: id, userId });
      if (found) return found;
      const legacy = await legacyFindOne({ _id: id, userId });
      if (!legacy) return null;
      return ensureCanonicalMirror(legacy);
    }
    const visible = await this.findVisibleDirectory(id, userId);
    if (!visible) return null;
    const found = await WorkingDirectory.findById(id);
    if (found) return found;
    const legacy = await legacyFindOne({ _id: id });
    if (!legacy) return null;
    return ensureCanonicalMirror(legacy);
  }

  private async syncLegacyUpdate(id: string, set: Record<string, unknown>): Promise<void> {
    if (!legacyCollectionReady() || !mongoose.isValidObjectId(id)) return;
    try {
      await legacyCol().updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: set });
    } catch {
      // 忽略镜像失败
    }
  }

  async detectGitRepo(controllerId: string, workingDirectoryId: string, userId: string): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    if (controller.status !== 'online') {
      throw new Error('Controller is offline');
    }

    const directory = await this.findDirectoryForController(controllerId, workingDirectoryId, userId);
    if (!directory) {
      throw new Error('Working directory not found');
    }

    const redis = getRedisClient();
    const pathMd5 = createHash('md5').update(String(directory.path)).digest('hex');

    const cached = await redis.get(`git:branches:${controllerId}:${pathMd5}`);
    if (cached) {
      return JSON.parse(cached);
    }

    const requestId = `git_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    await publish('session:command', {
      type: 'git:check',
      requestId,
      controllerId,
      path: directory.path,
    });

    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const result = await redis.get(`git:check:${requestId}`);
      if (result) {
        await redis.del(`git:check:${requestId}`);
        const parsed = JSON.parse(result);
        if (parsed.isGitRepo !== undefined) {
          const patch: Record<string, unknown> = { isGitRepo: parsed.isGitRepo };
          if (typeof parsed.defaultBranch === 'string' && parsed.defaultBranch) {
            patch.defaultBranch = parsed.defaultBranch;
          }
          await WorkingDirectory.findByIdAndUpdate(workingDirectoryId, patch);
          await this.syncLegacyUpdate(workingDirectoryId, patch);
        }
        return parsed;
      }
    }

    throw new Error('Git detection timeout');
  }

  private async findDirectoryForController(
    controllerId: string,
    workingDirectoryId: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    if (!getWorkspaceContext()) {
      const query = { _id: workingDirectoryId, userId };
      const found = (await WorkingDirectory.findOne(query).lean()) as Record<string, unknown> | null;
      return found ?? legacyFindOne(query);
    }
    const query = { _id: workingDirectoryId, controllerId };
    const found = (await WorkingDirectory.findOne(query).lean()) as Record<string, unknown> | null;
    if (found) return found;
    if (!mongoose.isValidObjectId(workingDirectoryId)) return null;
    return legacyFindOne({
      _id: new mongoose.Types.ObjectId(workingDirectoryId),
      controllerId: new mongoose.Types.ObjectId(controllerId),
    });
  }

  async createFolder(controllerId: string, userId: string, parentPath: string, folderName: string): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    if (controller.status !== 'online') {
      throw new Error('Controller is offline');
    }

    const redis = getRedisClient();
    const requestId = `mkdir_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    await publish('session:command', {
      type: 'fs:mkdir',
      requestId,
      controllerId,
      parentPath,
      folderName,
    });

    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const result = await redis.get(`fs:mkdir:${requestId}`);
      if (result) {
        await redis.del(`fs:mkdir:${requestId}`);
        const parsed = JSON.parse(result);
        if (!parsed.success) {
          throw new Error(parsed.error || 'Failed to create folder');
        }
        return { name: parsed.name, path: parsed.path, isDirectory: true };
      }
    }

    throw new Error('Create folder timeout');
  }

  async initGitRepo(controllerId: string, workingDirectoryId: string, userId: string): Promise<boolean> {
    assertWorkspaceWritable(getWorkspaceContext());
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    if (controller.status !== 'online') {
      throw new Error('Controller is offline');
    }

    const directory = await this.findDirectoryForController(controllerId, workingDirectoryId, userId);
    if (!directory) {
      throw new Error('Working directory not found');
    }

    const redis = getRedisClient();
    const requestId = `git_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    await publish('session:command', {
      type: 'git:init',
      requestId,
      controllerId,
      path: directory.path,
    });

    for (let i = 0; i < 60; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const result = await redis.get(`git:init:${requestId}`);
      if (result) {
        await redis.del(`git:init:${requestId}`);

        const pathMd5 = createHash('md5').update(String(directory.path)).digest('hex');
        await redis.del(`git:branches:${controllerId}:${pathMd5}`);

        const parsed = JSON.parse(result);
        if (!parsed.success) {
          throw new Error(parsed.error || 'Git init failed');
        }
        return true;
      }
    }

    throw new Error('Git init timeout');
  }

  /** 写操作：同时写新集合与旧集合的字段（测试 mock 安全跳过 legacy）。 */
  async updateFields(id: string, set: Record<string, unknown>): Promise<void> {
    await WorkingDirectory.findByIdAndUpdate(id, set);
    await this.syncLegacyUpdate(id, set);
  }

  private mergeById(
    canonical: Record<string, unknown>[],
    legacy: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    const map = new Map<string, Record<string, unknown>>();
    for (const doc of legacy) map.set(String(doc._id), doc);
    for (const doc of canonical) map.set(String(doc._id), doc);
    return [...map.values()];
  }

  private mapWorkingDirectory(directory: Record<string, unknown>): Record<string, unknown> {
    return {
      id: String(directory._id),
      userId: directory.userId ? String(directory.userId) : null,
      controllerId: directory.controllerId ? String(directory.controllerId) : null,
      name: directory.name,
      path: directory.path,
      isEnabled: directory.isEnabled,
      isGitRepo: directory.isGitRepo ?? null,
      defaultBranch: directory.defaultBranch || null,
      createdAt: directory.createdAt instanceof Date
        ? directory.createdAt.toISOString()
        : String(directory.createdAt ?? new Date().toISOString()),
      updatedAt: directory.updatedAt instanceof Date
        ? directory.updatedAt.toISOString()
        : String(directory.updatedAt ?? new Date().toISOString()),
    };
  }
}

export const workingDirectoryService = new WorkingDirectoryService();
