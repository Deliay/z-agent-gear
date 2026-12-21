import DataLoader from 'dataloader';
import mongoose from 'mongoose';
import { logger as rootLogger } from '../../observability/logger.js';
import { CloudContainer } from '../../models/cloud-container.js';
import { CloudHost } from '../../models/cloud-host.js';
import { cloudHostService } from '../../services/cloud-host-service.js';
import { cloudStorageService } from '../../services/cloud-storage-service.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { actorFilter } from '../../services/workspace-context.js';
import type { AuthContext } from '../resolvers/auth.js';

type Doc = Record<string, unknown>;

const log = rootLogger.child({ component: 'cloud-host-loaders' });

export interface CloudHostStorageEntry {
  /** `CloudStorageSummary` 形状（不含 currentArchive 等内部字段）。 */
  summary: Doc;
  hasCurrentArchive: boolean;
}

export interface CloudHostLoaders {
  /** 存储 id → 摘要与 currentArchive 存在性（隐藏内部字段）。 */
  hostStorage: DataLoader<string, CloudHostStorageEntry | null>;
  /** 容器 id → cloudcontainers.agentGearVersion（缺失/失败 null）。 */
  containerAgentGearVersion: DataLoader<string, string | null>;
  /** 云容器 hostId → 最新 initializing 容器的 currentWorkloadName（无则 null）。 */
  workloadInstalling: DataLoader<string, string | null>;
  /** 工作目录 id → 原始目录视图（含 userId/controllerId/path，归属校验由调用方执行）。 */
  workingDirectory: DataLoader<string, Doc | null>;
  /** 控制器 id → 未软删云容器文档（Controller.cloudHost 批量加载）。 */
  controllerCloudHost: DataLoader<string, Doc | null>;
  /** 控制器 id → 活动会话数（status != ended，显式作用域聚合）。 */
  activeSessionCount: DataLoader<string, number>;
}

function warnDegraded(loader: string, batchSize: number, err: unknown): void {
  log.warn({ err, loader, batchSize }, 'cloud host loader degraded');
}

function validObjectIdStrings(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => mongoose.isValidObjectId(id)))];
}

/**
 * 云容器请求级批量加载器集合。
 *
 * **每请求新建**：闭包绑定当前请求 `userId`，禁止模块级单例，避免跨请求/跨用户串用缓存。
 * 每类加载器独立捕获批量查询异常，记录 warn 并返回该字段降级值，不阻断列表主体。
 */
export function createCloudHostLoaders(input: { userId: string }): CloudHostLoaders {
  const { userId } = input;

  const hostStorage = new DataLoader<string, CloudHostStorageEntry | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await cloudStorageService.getSummariesByIds(unique);
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('hostStorage', unique.length, err);
      return ids.map(() => null);
    }
  });

  const containerAgentGearVersion = new DataLoader<string, string | null>(async (ids) => {
    const unique = [...new Set(ids)];
    const valid = validObjectIdStrings(unique);
    if (valid.length === 0) return ids.map(() => null);
    try {
      const docs = (await CloudContainer.find({
        _id: { $in: valid.map((id) => new mongoose.Types.ObjectId(id)) },
      })
        .select('agentGearVersion')
        .lean()) as Doc[];
      const map = new Map<string, string | null>();
      for (const doc of docs) {
        map.set(
          String(doc._id),
          typeof doc.agentGearVersion === 'string' && doc.agentGearVersion
            ? doc.agentGearVersion
            : null,
        );
      }
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('containerAgentGearVersion', unique.length, err);
      return ids.map(() => null);
    }
  });

  const workloadInstalling = new DataLoader<string, string | null>(async (ids) => {
    const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return ids.map(() => null);
    try {
      const docs = (await CloudContainer.find({
        hostId: { $in: unique },
        status: 'initializing',
      })
        .sort({ createdAt: -1 })
        .lean()) as Doc[];
      const map = new Map<string, string | null>();
      for (const doc of docs) {
        const hostId = String(doc.hostId ?? '');
        if (!hostId || map.has(hostId)) continue;
        map.set(
          hostId,
          typeof doc.currentWorkloadName === 'string' && doc.currentWorkloadName
            ? doc.currentWorkloadName
            : null,
        );
      }
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('workloadInstalling', unique.length, err);
      return ids.map(() => null);
    }
  });

  const workingDirectory = new DataLoader<string, Doc | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await workingDirectoryService.findByIdsForLoader(unique);
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('workingDirectory', unique.length, err);
      return ids.map(() => null);
    }
  });

  const controllerCloudHost = new DataLoader<string, Doc | null>(async (ids) => {
    const unique = [...new Set(ids)];
    const valid = validObjectIdStrings(unique);
    if (valid.length === 0) return ids.map(() => null);
    try {
      const hosts = (await CloudHost.find({
        controllerId: { $in: valid.map((id) => new mongoose.Types.ObjectId(id)) },
        ...actorFilter(userId),
        deletedAt: null,
      }).lean()) as Doc[];
      const map = new Map<string, Doc>();
      for (const host of hosts) {
        const controllerId = String(host.controllerId ?? '');
        if (controllerId && !map.has(controllerId)) map.set(controllerId, host);
      }
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('controllerCloudHost', unique.length, err);
      return ids.map(() => null);
    }
  });

  const activeSessionCount = new DataLoader<string, number>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const counts = await cloudHostService.countActiveSessionsByControllerIds(unique, userId);
      return ids.map((id) => counts.get(id) ?? 0);
    } catch (err) {
      warnDegraded('activeSessionCount', unique.length, err);
      return ids.map(() => 0);
    }
  });

  return {
    hostStorage,
    containerAgentGearVersion,
    workloadInstalling,
    workingDirectory,
    controllerCloudHost,
    activeSessionCount,
  };
}

/**
 * 从 GraphQL 请求 context 获取（或惰性挂载）请求级加载器。
 * 禁止模块级缓存；context 生命周期结束即释放。
 */
export function getCloudHostLoaders(context: AuthContext, userId: string): CloudHostLoaders {
  if (context.cloudHostLoaders) return context.cloudHostLoaders;
  const loaders = createCloudHostLoaders({ userId });
  context.cloudHostLoaders = loaders;
  return loaders;
}
